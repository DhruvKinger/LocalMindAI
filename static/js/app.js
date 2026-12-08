import {element, markdown, metricCards, stopGeneration, streamChat} from "./chat.js";
import {load, newConversation, save} from "./storage.js";

const $ = id => document.getElementById(id);
const state = load();
let installed = [];
let view = "chat";
let run = null;
let refreshVersion = 0;
let prefsChat = null;
const presets = {
  general: "You are a helpful general assistant. Give clear, concise answers and say when you are unsure.",
  coding: "You are a coding assistant. Provide readable code, explain key decisions, and flag important edge cases.",
  tutor: "You are a patient tutor. Explain concepts with simple examples and check understanding before advancing.",
  writer: "You are a professional writing assistant. Adapt tone to the audience and favor precise, readable language.",
};

function current() {
  return state.conversations.find(chat => chat.id === state.active);
}

function report(id, message = "", error = false) {
  $(id).textContent = message;
  $(id).classList.toggle("error", error);
}

function persist() {
  if (!save(state)) report("chat-status", "Browser storage is unavailable or full. Changes are in memory only.", true);
}

function addChat() {
  const chat = newConversation();
  chat.model = current()?.model || installed[0]?.name || "";
  state.active = chat.id;
  state.conversations.unshift(chat);
  return chat;
}

if (!current()) addChat();
document.documentElement.dataset.theme = state.theme;

function setSidebar(open) {
  $("sidebar").classList.toggle("open", open);
  $("sidebar-toggle").setAttribute("aria-expanded", String(open));
}

function navigate(next) {
  view = next;
  $("chat-view").hidden = next !== "chat";
  $("compare-view").hidden = next !== "compare";
  $("view-title").textContent = next === "chat" ? "Chat" : "Model comparison";
  if (next === "compare") $("compare-nav").setAttribute("aria-current", "page");
  else $("compare-nav").removeAttribute("aria-current");
  setSidebar(false);
}

function selectModels(select, preferred, fallbackIndex = 0, keepMissing = false) {
  const options = installed.map(item => new Option(item.name, item.name));
  const found = installed.some(item => item.name === preferred);
  if (keepMissing && preferred && !found) options.unshift(new Option(preferred + " (unavailable)", preferred));
  if (!options.length) options.push(new Option("No models available", ""));
  select.replaceChildren(...options);
  select.value = found || (keepMissing && preferred) ? preferred :
    installed[fallbackIndex]?.name || installed[0]?.name || "";
}

function modelAvailable(name) {
  return installed.some(item => item.name === name);
}

function updateControls() {
  const busy = Boolean(run);
  for (const id of ["new-chat", "chat-model", "model-a", "model-b", "cold", "settings-open"]) {
    $(id).disabled = busy || (["chat-model", "model-a", "model-b"].includes(id) && !installed.length);
  }
  $("send").disabled = busy || !modelAvailable(current().model);
  $("compare-run").disabled = busy || installed.length < 2;
  $("chat-stop").hidden = run?.kind !== "chat" || run.stopped;
  $("compare-stop").hidden = run?.kind !== "compare" || run.stopped;
  for (const button of $("history").querySelectorAll("button")) button.disabled = busy;
}

function bytes(size) {
  if (!Number.isFinite(size)) return "";
  if (size === 0) return "0 B";
  return size >= 1e9 ? (size / 1e9).toFixed(2) + " GB" : (size / 1e6).toFixed(0) + " MB";
}

function updateModel() {
  const chat = current();
  const model = installed.find(item => item.name === chat.model);
  $("active-model").textContent = model?.name || (chat.model ? chat.model + " (unavailable)" : "No model selected");
  $("model-meta").textContent = [bytes(model?.size), model?.details?.parameter_size].filter(Boolean).join(" · ");
  updateControls();
}

async function refreshModels() {
  const stamp = ++refreshVersion;
  try {
    const response = await fetch("/api/models", {cache: "no-store"});
    const data = await response.json();
    if (stamp !== refreshVersion) return;
    installed = data.models;
    const loaded = data.loaded.map(item => {
      const gpu = item.size_vram;
      const size = item.size;
      let processor = "";
      if (Number.isFinite(gpu) && Number.isFinite(size) && size > 0 && gpu >= 0) {
        const percent = Math.min(100, Math.max(0, Math.round(gpu / size * 100)));
        processor = percent === 0 ? " · CPU" : percent === 100 ? " · GPU" : ` · ${percent}% GPU / ${100 - percent}% CPU`;
      }
      return item.name + processor;
    });
    const status = $("status");
    status.className = data.connected ? "status connected" : "status disconnected";
    status.lastElementChild.textContent = data.connected ? "Ollama connected" : "Ollama unavailable";
    const detail = data.error || data.warning || (loaded.length ? "Loaded: " + loaded.join(", ") : "No models loaded");
    status.title = detail;
    $("active-model").title = detail;
    if (!current().model && installed.length) {
      current().model = installed[0].name;
      persist();
    }
    selectModels($("chat-model"), current().model, 0, true);
    selectModels($("model-a"), $("model-a").value);
    selectModels($("model-b"), $("model-b").value, 1);
    updateModel();
    if (!data.connected || !installed.length || data.warning) {
      report("model-status", data.error || data.warning || "No models installed. Use ollama pull to download a chat model.", true);
    } else {
      report("model-status", detail);
    }
  } catch {
    if (stamp !== refreshVersion) return;
    installed = [];
    $("status").className = "status disconnected";
    $("status").lastElementChild.textContent = "Status unavailable";
    report("model-status", "Could not check Ollama. Try refreshing.", true);
    updateControls();
  }
}

function renderHistory() {
  $("history").replaceChildren(...state.conversations.map(chat => {
    const row = element("div", "history-row" + (state.active === chat.id ? " active" : ""));
    const open = element("button", "", chat.title);
    open.title = chat.title;
    if (state.active === chat.id) open.setAttribute("aria-current", "true");
    open.onclick = () => {
      state.active = chat.id;
      persist();
      report("chat-status");
      navigate("chat");
      renderChat();
    };
    const remove = element("button", "icon", "×");
    remove.setAttribute("aria-label", "Delete " + chat.title);
    remove.onclick = () => {
      if (chat.messages.length && !confirm("Delete this conversation?")) return;
      state.conversations = state.conversations.filter(item => item !== chat);
      if (current() === undefined) state.active = state.conversations[0]?.id;
      if (!current()) addChat();
      persist();
      renderChat();
    };
    row.append(open, remove);
    return row;
  }));
}

function messageView(message) {
  const article = element("article", "message " + message.role);
  const body = element("div", "message-body");
  article.append(element("div", "message-name", message.role === "user" ? "You" : message.model || "LocalMind AI"), body);
  if (message.role === "assistant") {
    const tools = element("div", "message-tools");
    const copy = element("button", "", "Copy");
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(message.content);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Copy unavailable";
      }
    };
    tools.append(copy, element("span", "", message.note || ""));
    article.append(tools);
    if (message.result) article.append(metricCards(message.result));
    markdown(body, message.content || message.note || "Waiting for Ollama…");
  } else {
    body.textContent = message.content;
  }
  return {article, body};
}

function scrollBottom() {
  const scroll = $("chat-scroll");
  scroll.scrollTop = scroll.scrollHeight;
}

function renderChat() {
  const chat = current();
  selectModels($("chat-model"), chat.model, 0, true);
  $("messages").replaceChildren(...chat.messages.map(message => messageView(message).article));
  $("welcome").hidden = Boolean(chat.messages.length);
  renderHistory();
  updateModel();
  scrollBottom();
}

function requestHistory(messages) {
  const history = [];
  for (let i = 0; i < messages.length - 1; i++) {
    const message = messages[i];
    const reply = messages[i + 1];
    if (message.role === "user" && reply.role === "assistant" && reply.content.trim()) {
      history.push(message, reply);
      i++;
    }
  }
  history.push(messages.at(-1));
  const latest = history.slice(-79).map(({role, content}) => ({role, content}));
  const encoder = new TextEncoder();
  while (latest.length > 1 && encoder.encode(JSON.stringify(latest)).length > 200000) {
    latest.splice(0, 2);
  }
  return latest;
}

function finish() {
  run = null;
  updateControls();
  refreshModels();
}

$("chat-form").onsubmit = async event => {
  event.preventDefault();
  const chat = current();
  const content = $("prompt").value.trim();
  if (run || !content || !modelAvailable(chat.model)) return;
  const operation = run = {kind: "chat", stopped: false};
  report("chat-status");
  $("prompt").value = "";
  if (!chat.messages.length) {
    const title = Array.from(content.replace(/\s+/g, " "));
    chat.title = title.slice(0, 44).join("") + (title.length > 44 ? "…" : "");
  }
  chat.messages.push({role: "user", content});
  const messages = requestHistory(chat.messages);
  persist();
  renderChat();
  const answer = {role: "assistant", model: chat.model, content: ""};
  chat.messages.push(answer);
  const {article, body} = messageView(answer);
  $("messages").append(article);
  scrollBottom();
  try {
    answer.result = await streamChat(operation, {model: chat.model, messages, system: chat.system}, text => {
      const pane = $("chat-scroll");
      const nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 90;
      answer.content += text;
      markdown(body, answer.content);
      if (nearBottom) scrollBottom();
    }, omitted => report("chat-status", `Context limit reached. Omitted ${omitted / 2} older turn(s) from this request.`));
    if (answer.result.reason === "length") answer.note = "Output limit reached.";
    if (!answer.content.trim()) answer.note = "Ollama returned no visible text.";
  } catch (error) {
    answer.note = operation.stopped ? "Generation stopped." : error.message;
    report("chat-status", answer.note, !operation.stopped);
  } finally {
    persist();
    renderChat();
    finish();
  }
};

$("compare-form").onsubmit = async event => {
  event.preventDefault();
  if (run) return;
  const names = [$("model-a").value, $("model-b").value];
  const content = $("compare-prompt").value.trim();
  if (!content || names[0] === names[1] || names.some(name => !modelAvailable(name))) {
    report("compare-status", "Enter a prompt and choose two different installed models.", true);
    return;
  }
  const cold = $("cold").checked;
  const operation = run = {kind: "compare", stopped: false};
  updateControls();
  $("comparison-results").hidden = false;
  const targets = ["result-a", "result-b"].map((id, index) => {
    const body = element("div", "message-body", "Waiting to run…");
    $(id).replaceChildren(element("h2", "", names[index]), body);
    return {panel: $(id), body};
  });
  let failures = 0;
  try {
    for (const [index, model] of names.entries()) {
      if (operation.stopped) break;
      const {panel, body} = targets[index];
      report("compare-status", `Running model ${index + 1} of 2 · ${model}`);
      let output = "";
      body.textContent = "Waiting for Ollama…";
      try {
        const result = await streamChat(operation, {model, cold, messages: [{role: "user", content}]}, text => {
          output += text;
          markdown(body, output);
        });
        if (!output.trim()) body.textContent = "Ollama returned no visible text.";
        panel.append(element("p", "muted", result.startup === "cold" ? "Cold start" : "Warm start"), metricCards(result, true));
      } catch (error) {
        failures++;
        panel.append(element("p", "feedback error", operation.stopped ? "Generation stopped." : error.message));
        if (!output) body.textContent = "";
      }
    }
    if (operation.stopped && targets[1].body.textContent === "Waiting to run…") {
      targets[1].body.textContent = "Cancelled before this model ran.";
    }
    report("compare-status", operation.stopped ? "Comparison stopped." :
      failures ? "Comparison finished with errors." : "Comparison complete.", Boolean(failures && !operation.stopped));
  } finally {
    finish();
  }
};

$("new-chat").onclick = () => {
  if (current().messages.length || current().system) addChat();
  $("prompt").value = "";
  report("chat-status");
  persist();
  navigate("chat");
  renderChat();
  $("prompt").focus();
};
$("chat-model").onchange = () => {
  current().model = $("chat-model").value;
  persist();
  updateModel();
};
$("refresh").onclick = refreshModels;
$("compare-nav").onclick = () => navigate(view === "chat" ? "compare" : "chat");
$("sidebar-toggle").onclick = () => setSidebar(!$("sidebar").classList.contains("open"));
$("chat-stop").onclick = $("compare-stop").onclick = () => {
  stopGeneration(run);
  updateControls();
};
$("prompt").onkeydown = event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!$("send").disabled) $("chat-form").requestSubmit();
  }
};
for (const button of document.querySelectorAll("[data-prompt]")) {
  button.onclick = () => {
    $("prompt").value = button.dataset.prompt;
    $("prompt").focus();
  };
}
$("settings-open").onclick = () => {
  prefsChat = current();
  $("theme").value = state.theme;
  $("system").value = prefsChat.system;
  $("preset").value = Object.keys(presets).find(key => presets[key] === prefsChat.system) || "";
  $("settings").showModal();
};
$("settings-close").onclick = () => $("settings").close();
$("preset").onchange = () => {
  if (presets[$("preset").value]) $("system").value = presets[$("preset").value];
};
$("system").oninput = () => { $("preset").value = ""; };
$("theme").onchange = () => {
  state.theme = $("theme").value;
  document.documentElement.dataset.theme = state.theme;
  persist();
};
$("settings-save").onclick = () => {
  prefsChat.system = $("system").value.trim();
  persist();
  $("settings").close();
};
$("clear-history").onclick = () => {
  if (!confirm("Clear every conversation and its settings from this browser?")) return;
  state.conversations = [];
  addChat();
  $("prompt").value = "";
  report("chat-status");
  persist();
  $("settings").close();
  navigate("chat");
  renderChat();
};

renderChat();
refreshModels();
