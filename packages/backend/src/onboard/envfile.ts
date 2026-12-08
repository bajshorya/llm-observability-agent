/**
 * Editing a .env file without destroying it.
 *
 * `applyEnv` changes the keys it is given and leaves every other line, comment
 * and blank exactly as it was, so running the wizard on a configured install
 * cannot lose anything a person wrote by hand. A key that exists as an active
 * line is replaced in place; one that exists only as a commented example
 * (`# GITHUB_REPO=owner/name`) is switched on at that spot; one that does not
 * exist is appended. Pure: text in, text out.
 */

const KEY = /^(?:\s*#\s*)?([A-Z][A-Z0-9_]*)=/;
const ACTIVE = (key: string) => new RegExp(`^${key}=`);
const COMMENTED = (key: string) => new RegExp(`^\\s*#\\s*${key}=`);

/** Quote only when the value would otherwise be misread: spaces, `#`, quotes. */
export function formatValue(value: string): string {
  if (value === "" || !/[\s#"'\\$`]/.test(value)) return value;
  return `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function applyEnv(text: string, updates: Readonly<Record<string, string>>): string {
  const lines = text.split("\n");
  const pending = new Map(Object.entries(updates));

  for (const [key, value] of pending) {
    const rendered = `${key}=${formatValue(value)}`;
    let index = lines.findIndex((line) => ACTIVE(key).test(line));
    if (index === -1) index = lines.findIndex((line) => COMMENTED(key).test(line));
    if (index !== -1) {
      lines[index] = rendered;
      pending.delete(key);
    }
  }

  if (pending.size > 0) {
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    lines.push("", "# Added by `pnpm onboard`");
    for (const [key, value] of pending) lines.push(`${key}=${formatValue(value)}`);
  }

  const out = lines.join("\n");
  return out.endsWith("\n") ? out : `${out}\n`;
}

/** The active KEY=value pairs, without unquoting beyond one pair of double quotes. */
export function readEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    const match = KEY.exec(line);
    if (!match?.[1]) continue;
    const raw = line.slice(line.indexOf("=") + 1).trim();
    out[match[1]] = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw;
  }
  return out;
}
