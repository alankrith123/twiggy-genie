import { Client as NewClient, StreamableHTTPClientTransport as NewTransport } from '@modelcontextprotocol/client';
import { Client as OldClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OldTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface ToolReply {
  isError: boolean;
  /** The typed result, or the refusal read from the text. */
  data: any;
  text: string;
  /** What the server says about the call itself, after the result. */
  notes: string[];
  structured: unknown;
}

export interface McpUser {
  tools(): Promise<any[]>;
  instructions(): string | undefined;
  call(name: string, args?: Record<string, unknown>): Promise<ToolReply>;
  close(): Promise<void>;
}

export type ClientKind = 'current SDK' | 'current SDK, newest protocol' | 'old SDK';

/** Connects the way an outside assistant would: by URL and bearer token, through a published SDK. */
export async function connectMcp(url: string, token: string, kind: ClientKind = 'current SDK'): Promise<McpUser> {
  const requestInit = { headers: { Authorization: `Bearer ${token}` } };
  const info = { name: 'test', version: '1.0.0' };
  const endpoint = new URL('/mcp', url);

  let client: OldClient | NewClient;
  if (kind === 'old SDK') {
    client = new OldClient(info);
    await client.connect(new OldTransport(endpoint, { requestInit }) as never);
  } else {
    const newest = kind === 'current SDK, newest protocol';
    client = new NewClient(info, newest ? { versionNegotiation: { mode: 'auto' } } : {});
    await client.connect(new NewTransport(endpoint, { requestInit }));
  }

  return {
    tools: async () => (await client.listTools()).tools,
    instructions: () => client.getInstructions(),
    async call(name, args = {}) {
      const result: any = await client.callTool({ name, arguments: args } as never);
      const [text = '', ...notes] = result.content.map((part: any) => part.text ?? '');
      return {
        isError: result.isError === true,
        text,
        notes,
        structured: result.structuredContent,
        data: result.structuredContent ?? tryJson(text),
      };
    },
    close: () => client.close(),
  };
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
