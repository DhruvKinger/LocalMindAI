export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function inline(node, text) {
  const pattern = /(`[^`]+?`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const value = match[0];
    const bold = value.startsWith("**");
    const size = bold ? 2 : 1;
    node.append(document.createTextNode(text.slice(start, match.index)),
      element(bold ? "strong" : value.startsWith("`") ? "code" : "em", "", value.slice(size, -size)));
    start = match.index + value.length;
  }
  node.append(document.createTextNode(text.slice(start)));
}

export function markdown(container, text) {
  const fragment = document.createDocumentFragment();
  let code = null;
  let list = null;
  let paragraph = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (code) {
        code = null;
      } else {
        const pre = element("pre");
        code = element("code");
        pre.append(code);
        fragment.append(pre);
      }
      list = paragraph = null;
      continue;
    }
    if (code) {
      code.append(document.createTextNode(line + "\n"));
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/.exec(line);
    if (item) {
      const tag = item[2] ? "OL" : "UL";
      if (list?.tagName !== tag) {
        list = element(tag);
        if (item[2]) list.start = Number(item[2]);
        fragment.append(list);
      }
      const li = element("li");
      inline(li, item[3]);
      list.append(li);
      paragraph = null;
      continue;
    }
    list = null;
    if (heading) {
      const title = element("h" + Math.max(2, heading[1].length));
      inline(title, heading[2]);
      fragment.append(title);
      paragraph = null;
    } else if (!line.trim()) {
      paragraph = null;
    } else {
      if (!paragraph) {
        paragraph = element("p");
        fragment.append(paragraph);
      } else {
        paragraph.append(document.createTextNode("\n"));
      }
      inline(paragraph, line);
    }
  }
  container.replaceChildren(fragment);
}

export function metricCards(result, comparison = false) {
  const m = result.metrics;
  const seconds = value => Number.isFinite(value) ? (value / 1e9).toFixed(3) + " s" : "—";
  const count = value => Number.isFinite(value) ? value.toLocaleString() : "—";
  const cards = element("div", "metrics");
  for (const [name, value] of [
    ["Ollama total", seconds(m.total_duration)], ["Model load", seconds(m.load_duration)],
    ["Output tokens", count(m.eval_count)],
    ["Tokens / sec", Number.isFinite(m.tokens_per_second) ? m.tokens_per_second.toFixed(1) : "—"],
    ...(!comparison ? [
      ["First visible token", seconds(result.firstTokenNS)], ["Cloud API charges", "₹0"],
    ] : []),
  ]) {
    const card = element("div", "metric");
    card.append(element("small", "", name), element("strong", "", value));
    cards.append(card);
  }
  const details = element("details");
  details.append(element("summary", "", "Technical details"), element("p", "",
    `Model: ${result.model} · ${result.startup} start · Input tokens: ${count(m.prompt_eval_count)} · Prompt processing: ${seconds(m.prompt_eval_duration)} · Token generation: ${seconds(m.eval_duration)}`));
  const section = element("div");
  section.append(cards, details);
  return section;
}

export function stopGeneration(run) {
  if (!run) return;
  run.stopped = true;
  const request = run.request;
  if (!request) return;
  fetch(`/api/chat/${request.id}/cancel`, {method: "POST", keepalive: true}).catch(() => {});
  request.controller.abort();
}

export async function streamChat(run, options, onToken, onContext) {
  const id = crypto.randomUUID();
  const controller = new AbortController();
  run.request = {id, controller};
  let reader;
  let firstTokenNS = null;
  const started = performance.now();
  try {
    const response = await fetch("/api/chat", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({id, ...options}), signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (HTTP ${response.status}).`);
    }
    if (!response.body) throw new Error("This browser could not read the response stream.");
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const {value, done} = await reader.read();
      if (done) throw new Error("The response ended before Ollama finished.");
      buffer += decoder.decode(value, {stream: true});
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "context") onContext?.(event.omitted);
        if (event.type === "token") {
          onToken(event.text);
          if (firstTokenNS === null && event.text.trim()) {
            firstTokenNS = (performance.now() - started) * 1e6;
          }
        }
        if (event.type === "done") return {...event, firstTokenNS};
      }
    }
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    run.request = null;
  }
}
