// `URL.parse` and `URL.canParse` are missing before Safari 17/18, and client code ships unpolyfilled.
export function parseUrl(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

export function isWebUrl(value: string): boolean {
  const protocol = parseUrl(value)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

export const XHS_SCHEME = "xhsdiscover";

export function isXiaohongshuViewUrl(url: URL, href: string): boolean {
  return (
    url.protocol === `${XHS_SCHEME}:` &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash &&
    // URL collapses dot segments, including percent-encoded ones, before exposing pathname.
    href.slice(url.protocol.length) === `//${url.host}${url.pathname}` &&
    ((url.host === "item" && /^\/[A-Za-z0-9_-]+$/.test(url.pathname)) ||
      (url.host === "user" && /^\/(?:profile\/)?[A-Za-z0-9_-]+$/.test(url.pathname)))
  );
}
