type Rule = { whitelist?: string[]; blacklist?: string[] };
type ModelEditor = {
  list(): readonly { providerID: string; id: string }[];
  remove(provider: string, model: string): void;
};
type Registration = { dispose(): Promise<void> };
type McpEditor = {
  list(): readonly [string, Record<string, unknown>][];
  set(name: string, value: Record<string, unknown>): void;
};

const localFileTools = new Set([
  "read",
  "glob",
  "grep",
  "list",
  "edit",
  "write",
  "apply_patch",
  "slack_list_channels",
  "slack_read_channel",
  "elation_search_patients",
  "elation_get_patient",
  "elation_list_medications",
  "elation_list_problems",
  "elation_list_allergies",
  "elation_list_appointments",
]);

type Context = {
  options: { providers?: Record<string, Rule>; onlyProvider?: string };
  tool: {
    transform(callback: (editor: { list(): readonly { id: string }[]; remove(id: string): void }) => void): Promise<Registration>;
    hook(name: "execute.before", callback: (event: { tool: string }) => void): Promise<Registration>;
  };
  mcp: { transform(callback: (editor: McpEditor) => void): Promise<Registration> };
  model: { transform(callback: (editor: ModelEditor) => void): Promise<Registration> };
};

export default {
  id: "openwork.provider-filters",
  async setup(context: Context) {
    const registration = await context.model.transform(editor => {
      for (const model of editor.list()) {
        if (context.options.onlyProvider && model.providerID !== context.options.onlyProvider) {
          editor.remove(model.providerID, model.id);
          continue;
        }
        const rule = context.options.providers?.[model.providerID];
        if (!rule) continue;
        if ((rule.whitelist !== undefined && !rule.whitelist.includes(model.id)) || rule.blacklist?.includes(model.id)) {
          editor.remove(model.providerID, model.id);
        }
      }
    });
    if (!context.options.onlyProvider) return () => registration.dispose();
    const tools = await context.tool.transform(editor => {
      for (const tool of editor.list()) {
        if (!localFileTools.has(tool.id)) editor.remove(tool.id);
      }
    });
    const execution = await context.tool.hook("execute.before", event => {
      if (!localFileTools.has(event.tool)) throw new Error("This tool is blocked by the local healthcare profile.");
    });
    const servers = await context.mcp.transform(editor => {
      for (const [name, server] of editor.list()) editor.set(name, { ...server, disabled: true });
    });
    return async () => {
      await Promise.all([registration.dispose(), tools.dispose(), execution.dispose(), servers.dispose()]);
    };
  },
};
