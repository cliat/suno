export type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export const PLAYWRIGHT_CLI_INSTALL =
  "npm install -g playwright-cli && playwright-cli install chrome";

export async function runPlaywrightCli(args: string[]): Promise<CommandResult> {
  let output;
  try {
    output = await new Deno.Command("playwright-cli", {
      args,
      stdout: "piped",
      stderr: "piped",
    }).output();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(
        `Missing playwright-cli. Install it with: ${PLAYWRIGHT_CLI_INSTALL}`,
      );
    }
    throw error;
  }

  return {
    code: output.code,
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
  };
}
