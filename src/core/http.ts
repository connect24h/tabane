/** The fetch signature shared by app use cases and network sources. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
