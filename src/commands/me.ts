import type { CommandContext, CommandResult } from "./types";

export async function runMeCommand(ctx: CommandContext): Promise<CommandResult> {
  const account = await ctx.mail.account();

  return {
    data: { account },
    detail: [
      { label: "Host", value: `${account.host}:${account.port} (${account.tls ? "TLS" : "plain"})` },
      { label: "User", value: account.user },
      { label: "Auth", value: account.authKind },
      { label: "Folders", value: String(account.folderCount) },
      { label: "Capabilities", value: account.capabilities.slice(0, 12).join(" ") },
    ],
  };
}
