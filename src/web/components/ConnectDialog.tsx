import { useEffect, useState, type FormEvent } from 'react';
import type { TokenView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { Copyable, Dialog } from './ui';

/** Tokens and settings for ordering from another assistant. */
export function ConnectDialog({ onClose }: { onClose(): void }) {
  const [tokens, setTokens] = useState<TokenView[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState('');

  const reload = () => api.tokens().then(setTokens);
  useEffect(() => {
    reload().catch((failure: unknown) => setError(messageOf(failure)));
  }, []);

  async function attempt(work: () => Promise<void>) {
    setError('');
    try {
      await work();
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = String(new FormData(event.currentTarget).get('label'));
    void attempt(async () => setFresh((await api.createToken(label)).token));
  }

  const url = `${location.origin}/mcp`;
  return (
    <Dialog title="Order from another assistant" onClose={onClose}>
      <p className="muted">
        Claude, Cursor and other assistants get the same tools as Genie. Your diet, your allergies and the preview step
        count there too.
      </p>
      <h3>Sign in from the assistant</h3>
      <p className="muted">
        In Claude, open Settings, then Connectors, and add a custom connector with this address. It brings you here to
        sign in.
      </p>
      <Copyable text={url} />

      <h3>Or use a token</h3>
      <form className="row" onSubmit={create}>
        <label className="field">
          <span>Where will you use it?</span>
          <input name="label" type="text" required maxLength={60} placeholder="Claude on my laptop" />
        </label>
        <button className="button button-main">Create a token</button>
      </form>
      {fresh && (
        <div className="notice">
          <p>Copy it now. It is not shown again.</p>
          <Copyable text={fresh} />
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {tokens.length > 0 && (
        <>
          <h3>Connected assistants</h3>
          <ul className="past">
            {tokens.map((token) => (
              <li key={token.id}>
                <span>
                  <b>{token.label}</b>
                  <small>Works until {new Date(token.expires_at).toLocaleDateString()}</small>
                </span>
                <button
                  className="link danger"
                  onClick={() =>
                    attempt(async () => {
                      await api.deleteToken(token.id);
                    })
                  }
                >
                  Disconnect
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Settings with a token</h3>
      {setupsFor(url, fresh ?? 'YOUR_TOKEN').map(({ client, where, text }) => (
        <details key={client} className="setup">
          <summary>{client}</summary>
          <p className="muted">{where}</p>
          <Copyable text={text} />
        </details>
      ))}
    </Dialog>
  );
}

function setupsFor(url: string, token: string) {
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  const auth = `Bearer ${token}`;
  return [
    {
      client: 'Claude Desktop',
      where: 'Settings, Developer, Edit Config. Needs Node.js. Restart Claude afterwards.',
      text: json({
        mcpServers: {
          'twiggy-genie': {
            command: 'npx',
            args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AUTH_HEADER}'],
            env: { AUTH_HEADER: auth },
          },
        },
      }),
    },
    {
      client: 'Claude Code',
      where: 'Run this in a terminal.',
      text: `claude mcp add --transport http twiggy-genie ${url} --header "Authorization: ${auth}"`,
    },
    {
      client: 'Cursor',
      where: 'Add this to .cursor/mcp.json.',
      text: json({ mcpServers: { 'twiggy-genie': { url, headers: { Authorization: auth } } } }),
    },
    {
      client: 'Gemini CLI',
      where: 'Add this to ~/.gemini/settings.json.',
      text: json({ mcpServers: { 'twiggy-genie': { httpUrl: url, headers: { Authorization: auth } } } }),
    },
    {
      client: 'MCP Inspector',
      where: 'Run this in a terminal to list the tools.',
      text: `npx -y @modelcontextprotocol/inspector --cli ${url} --transport http --header "Authorization: ${auth}" --method tools/list`,
    },
  ];
}
