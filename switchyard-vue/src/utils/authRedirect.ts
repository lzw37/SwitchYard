// Only accept in-app destinations; authentication pages cannot be return targets.
export const sanitizeRedirect = (value: unknown): string => {
    if (
        typeof value !== "string" ||
        !value.startsWith("/") ||
        value.startsWith("//") ||
        /[\\\u0000-\u001f\u007f]/.test(value)
    ) {
        return "/";
    }

    const path = value.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
    if (/^\/(login|createuser)$/i.test(path)) return "/";
    return value;
};

// Keep the router-relative destination separate from the deployment base URL.
export const getLoginUrl = (
    location: Pick<Location, "pathname" | "search" | "hash">,
    baseUrl = "/",
): string | null => {
    const base = baseUrl.replace(/\/+$/, "");
    const pathname = base && location.pathname === base
        ? "/"
        : base && location.pathname.startsWith(`${base}/`)
            ? location.pathname.slice(base.length)
            : location.pathname;

    // Repeated 401s on the login page must not overwrite its return destination.
    if (/^\/login\/*$/i.test(pathname)) return null;

    const redirect = sanitizeRedirect(pathname + location.search + location.hash);
    return `${base}/login?redirect=${encodeURIComponent(redirect)}`;
};
