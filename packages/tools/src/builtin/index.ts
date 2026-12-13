import type { AnyTool } from "../types.js";
import { z } from "zod";

/** Provider-executed web tools. Results come back inside the model response. */
export const webSearchTool: AnyTool = {
  name: "web_search",
  description: "Search the web for current information. Results include source URLs.",
  schema: z.object({ query: z.string() }),
  risk: "read",
  defaultPolicy: "allow",
  kind: "server",
};

export const webFetchTool: AnyTool = {
  name: "web_fetch",
  description: "Fetch the full content of a web page or PDF by URL.",
  schema: z.object({ url: z.string() }),
  risk: "read",
  defaultPolicy: "allow",
  kind: "server",
};

export const BUILTIN_TOOLS: AnyTool[] = [webSearchTool, webFetchTool];
