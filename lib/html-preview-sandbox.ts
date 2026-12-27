// Both the response and the viewer's iframe require a unique opaque origin.
// The response CSP separately limits scripts to the viewer's two known helpers.
export const HTML_PREVIEW_SANDBOX = "allow-scripts";

/** Where the preview route serves a token's folder: `<prefix><token>/<path>`. */
export const HTML_PREVIEW_PATH_PREFIX = "/api/html-preview/";
