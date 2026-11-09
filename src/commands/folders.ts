import type { CommandContext, CommandResult } from "./types";

export async function runFoldersCommand(ctx: CommandContext): Promise<CommandResult> {
  const folders = await ctx.mail.folders();

  return {
    data: { count: folders.length, folders },
    table: {
      columns: [
        { name: "PATH" },
        { name: "NAME" },
        { name: "SPECIAL-USE" },
        { name: "SUBSCRIBED" },
      ],
      rows: folders.map((folder) => ({
        PATH: folder.path,
        NAME: folder.name,
        "SPECIAL-USE": folder.specialUse ?? "",
        SUBSCRIBED: folder.subscribed ? "yes" : "",
      })),
    },
  };
}
