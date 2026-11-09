import type { ConfigPathOptions } from "../config/config";
import { resolveConfigPath } from "../config/config";

export interface ConfigCommandResult {
  configPath: string | null;
  source: string;
  message: string;
}

/**
 * `emailb config path` must not require credentials, so it resolves only the
 * config file location instead of loading the full config.
 */
export function runConfigCommand(options: ConfigPathOptions): ConfigCommandResult {
  const configPath = resolveConfigPath(options);

  let source: string;
  if (options.configPath) {
    source = "--config";
  } else if (options.env?.EMAILBUDDY_CONFIG) {
    source = "EMAILBUDDY_CONFIG";
  } else if (configPath && configPath.endsWith("emailb.config.json") && configPath.includes("AppData")) {
    source = "user config";
  } else {
    source = configPath ? "local or user config" : "none found";
  }

  return {
    configPath,
    source,
    message: configPath ?? "No config file found; using environment variables.",
  };
}
