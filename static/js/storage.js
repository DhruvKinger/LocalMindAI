const key = "localmind.v1";
export const newConversation = () => ({
  id: crypto.randomUUID(), title: "New chat", model: "", system: "", messages: [],
});

export function load() {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    if (data && Array.isArray(data.conversations)) {
      return {
        theme: data.theme === "light" ? "light" : "dark",
        active: data.active,
        conversations: data.conversations.filter(chat => chat && typeof chat.id === "string" &&
          typeof chat.title === "string" && typeof chat.system === "string" && Array.isArray(chat.messages)),
      };
    }
  } catch {
    // A damaged or unavailable store can still be used in memory.
  }
  return {theme: "dark", active: null, conversations: []};
}

export function save(state) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
