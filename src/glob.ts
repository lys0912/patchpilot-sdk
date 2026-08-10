function escapeRegex(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

export function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function matchesGlob(path: string, pattern: string): boolean {
  const source = normalizePath(pattern);
  let regex = "^";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === "*" && source[index + 1] === "*") {
      if (source[index + 2] === "/") {
        regex += "(?:.*/)?";
        index += 2;
      } else {
        regex += ".*";
        index += 1;
      }
    } else if (char === "*") regex += "[^/]*";
    else if (char === "?") regex += "[^/]";
    else regex += escapeRegex(char);
  }
  return new RegExp(`${regex}$`).test(normalizePath(path));
}

export function matchesAny(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesGlob(path, pattern));
}
