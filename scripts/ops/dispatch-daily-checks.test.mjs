import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts", "ops", "dispatch-daily-checks.sh");
const TOKEN = "super-secret-dispatch-token";

function bashBin() {
  if (process.platform === "win32") {
    const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
    if (existsSync(gitBash)) {
      return gitBash;
    }
  }
  return "bash";
}

function toPosixPath(bash, filePath) {
  if (process.platform !== "win32") {
    return filePath;
  }
  const converted = spawnSync(bash, ["-c", `cygpath -u ${JSON.stringify(filePath)}`], {
    encoding: "utf8",
  });
  if (converted.status !== 0) {
    throw new Error(converted.stderr || converted.stdout);
  }
  return converted.stdout.trim();
}

/**
 * @param {{ token?: string, httpStatus?: string, curlExit?: string, omitTokenFile?: boolean }} [options]
 */
function runDispatch(options = {}) {
  const bash = bashBin();
  const dir = mkdtempSync(join(tmpdir(), "dispatch-daily-checks-"));
  const tokenFile = join(dir, "token");
  const argsFile = join(dir, "curl-args");
  const authFile = join(dir, "curl-auth");
  const curlPath = join(dir, "curl");
  if (!options.omitTokenFile) {
    writeFileSync(tokenFile, options.token ?? `${TOKEN}\n`, "utf8");
  }
  writeFileSync(
    curlPath,
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$@" > "$CURL_ARGS_FILE"',
      "auth=no",
      'for arg in "$@"; do',
      '  case "$arg" in',
      "    @*)",
      '      header="${arg#@}"',
      "      if grep -q '^Authorization: Bearer ' \"$header\"; then",
      "        auth=yes",
      "      fi",
      "      ;;",
      "  esac",
      "done",
      'printf "%s\\n" "$auth" > "$CURL_AUTH_FILE"',
      'if [ "${FAKE_CURL_EXIT:-0}" != "0" ]; then',
      '  exit "$FAKE_CURL_EXIT"',
      "fi",
      'printf "%s" "${FAKE_HTTP_STATUS:-204}"',
      "",
    ].join("\n"),
    "utf8",
  );
  const posixDir = toPosixPath(bash, dir);
  const posixCurl = toPosixPath(bash, curlPath);
  spawnSync(bash, ["-c", `chmod +x ${JSON.stringify(posixCurl)}`], { encoding: "utf8" });

  const tokenPath = options.omitTokenFile
    ? toPosixPath(bash, join(dir, "missing-token"))
    : toPosixPath(bash, tokenFile);
  const result = spawnSync(bash, ["-c", 'export PATH="$FAKE_BIN:$PATH"; exec bash "$DISPATCH_SCRIPT"'], {
    encoding: "utf8",
    env: {
      ...process.env,
      FAKE_BIN: posixDir,
      DISPATCH_SCRIPT: toPosixPath(bash, SCRIPT),
      YUM4LESS_GITHUB_DISPATCH_TOKEN_FILE: tokenPath,
      CURL_ARGS_FILE: toPosixPath(bash, argsFile),
      CURL_AUTH_FILE: toPosixPath(bash, authFile),
      FAKE_HTTP_STATUS: options.httpStatus ?? "204",
      FAKE_CURL_EXIT: options.curlExit ?? "0",
    },
  });

  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    args: existsSync(argsFile) ? readFileSync(argsFile, "utf8") : "",
    auth: existsSync(authFile) ? readFileSync(authFile, "utf8").trim() : "",
  };
}

describe("dispatch-daily-checks.sh", () => {
  it("posts reason nas and prints HTTP 204 without echoing the token", () => {
    const result = runDispatch();

    expect(result.status).toBe(0);
    expect(result.output).toContain("HTTP 204");
    expect(result.output).not.toContain(TOKEN);
    expect(result.args).not.toContain(TOKEN);
    expect(result.args).toContain(
      "https://api.github.com/repos/sfh1980/Yum4Less/actions/workflows/daily-checks.yml/dispatches",
    );
    expect(result.args).toContain('{"ref":"master","inputs":{"reason":"nas"}}');
    expect(result.auth).toBe("yes");
  });

  it("exits non-zero and still prints the HTTP status when GitHub refuses the token", () => {
    const result = runDispatch({ httpStatus: "401" });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("HTTP 401");
    expect(result.output).not.toContain(TOKEN);
  });

  it("exits non-zero when curl cannot reach GitHub", () => {
    const result = runDispatch({ curlExit: "7", httpStatus: "000" });

    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain(TOKEN);
  });

  it("exits non-zero when the token file is missing or empty", () => {
    const missing = runDispatch({ omitTokenFile: true });
    const empty = runDispatch({ token: " \n\t" });

    expect(missing.status).not.toBe(0);
    expect(missing.output).toMatch(/missing/);
    expect(missing.args).toBe("");
    expect(empty.status).not.toBe(0);
    expect(empty.output).toMatch(/empty/);
    expect(empty.output).not.toContain(TOKEN);
  });
});
