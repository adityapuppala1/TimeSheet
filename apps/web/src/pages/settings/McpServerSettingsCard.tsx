/**
 * WHAT: the "MCP server" tab in Workspace Settings — turn TimeSphere's Model Context Protocol
 * endpoint on, choose which tools an external AI client may call, and issue/revoke the bearer
 * credentials it authenticates with.
 * WHY split into its own file: same reasoning as PublicApiSettingsCard.tsx's header — each
 * settings domain gets its own file rather than growing WorkspaceSettings.tsx.
 * WHY the warnings are this prominent: the thing on the other end of this connection is a language
 * model, and a large share of the text it will read (ticket titles, descriptions, comments) is
 * written by people outside this workspace, because email and chat intake turn strangers' messages
 * into tickets. An admin switching on a write tool is accepting that an instruction hidden in one
 * of those messages could reach it. That trade-off has to be visible at the moment of the click,
 * not buried in documentation.
 *
 * THE SHAPE (2026-09-21): a board of three — the endpoint, the tools, the credentials — each tile
 * carrying its figure ("9 of 12 on · writes blocked", "2 active"), above three folding sections.
 * The endpoint's master switch sits in its section header so the server can be stopped without
 * opening anything. Tool descriptions are a paragraph each and there are twelve; each row shows
 * its first line and folds the rest, because the row is read once when deciding and the switch is
 * what is used after.
 */
import { askOnPhone } from "../../components/phone/settings/phone-ask";
import { SecretCopied } from "../../components/phone/settings/SecretCopied";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronRight, Copy, Eye, KeyRound, Plus, ShieldAlert, Trash2, Wrench } from "lucide-react";
import { useState } from "react";
import { SectionBoard, SettingsSection, useOpenSections, type BoardEntry } from "../../components/settings/settings-sections";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { McpMark } from "../../components/ui/connector-marks";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { SERVER_ORIGIN, settingsApi, userApi, type McpToolRow } from "../../services/api";
import { copyText } from "../../lib/clipboard";
import { cn } from "../../lib/utils";
import { EmptyState } from "../../components/ui/empty-state";
import { agoLabel, mcpCredentialsVerdict, mcpEndpointVerdict, mcpToolsVerdict } from "../../lib/settings-state";
import { runInBackground } from "../../lib/run-in-background";

const PREFIX = "mcp";
const OPEN_KEY = "ts.settings.mcp.open";

function CopyableSecret({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
      <code className="min-w-0 flex-1 truncate text-xs">{value}</code>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          runInBackground(copyText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }));
        }}
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </Button>
    </div>
  );
}

function ToolRow({
  tool,
  readOnly,
  writesAllowed,
  onToggle
}: {
  tool: McpToolRow;
  readOnly: boolean;
  writesAllowed: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  // A write tool while the workspace is read-only can't be switched on from here: flipping it
  // would look like it took effect while the server still refused every call. Turn writes on
  // first — one decision at a time, in the order that makes the second one meaningful.
  const blockedByReadOnly = tool.mutating && !writesAllowed;
  const checked = tool.override ?? tool.defaultEnabled;

  return (
    <div className="flex items-start gap-3 rounded-md border border-border px-3 py-2.5">
      <Switch
        id={`mcp-tool-${tool.name}`}
        checked={checked}
        disabled={readOnly || blockedByReadOnly}
        onCheckedChange={onToggle}
      />
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Label htmlFor={`mcp-tool-${tool.name}`} className={readOnly || blockedByReadOnly ? "" : "cursor-pointer"}>
            <code className="text-xs font-semibold">{tool.name}</code>
          </Label>
          {tool.mutating ? <Badge variant="warning">Writes</Badge> : <Badge variant="muted">Read-only</Badge>}
          {tool.destructive && (
            <Badge variant="destructive">
              <ShieldAlert className="mr-1 h-3 w-3" />
              Hard to undo
            </Badge>
          )}
          {tool.untrustedContent && (
            <Badge variant="muted" title="Results can contain text written by people outside this workspace">
              <Eye className="mr-1 h-3 w-3" />
              External text
            </Badge>
          )}
          {tool.permission && <code className="text-[11px] text-muted-foreground">needs {tool.permission}</code>}
        </div>
        <ToolDescription text={tool.description} />
        {blockedByReadOnly && (
          <p className="text-xs text-warning">Turn on "Allow write tools" above before enabling this.</p>
        )}
      </div>
    </div>
  );
}

/** The first sentence on the face of the row, the rest behind a fold. Twelve paragraphs of tool
 *  guidance were the tab's height; the first sentence is what tells the rows apart. */
function ToolDescription({ text }: { text: string }) {
  const split = text.search(/(?<=[.!?])\s+(?=[A-Z])/);
  const first = split === -1 ? text : text.slice(0, split);
  const rest = split === -1 ? "" : text.slice(split).trim();
  if (!rest) return <p className="text-xs text-muted-foreground">{text}</p>;
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-start gap-1 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none group-open:rotate-90" aria-hidden />
        <span>{first}</span>
      </summary>
      <p className="mt-1 pl-4.5">{rest}</p>
    </details>
  );
}

function mcpSummary(enabled: boolean, allowWrites: boolean): string {
  if (!enabled) return "Off. No client can connect until the endpoint is switched on — including one holding a valid credential.";
  return `An AI client can ${allowWrites ? "read and act on" : "read"} this workspace as the person its credential names.`;
}

export function McpServerSettingsCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const mcp = useQuery({ queryKey: ["settings", "mcp"], queryFn: settingsApi.getMcp });
  // Only rendered inside the credential form, but the list is small and already cached by the
  // Users page in most sessions.
  const users = useQuery({ queryKey: ["users", "list"], queryFn: userApi.list });

  const [newName, setNewName] = useState("");
  const [newUserId, setNewUserId] = useState("");
  /** Empty = unrestricted, which is what every credential issued before this existed does. */
  const [newTools, setNewTools] = useState<string[]>([]);
  const [newExpiry, setNewExpiry] = useState("");
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  const update = useMutation({
    mutationFn: settingsApi.updateMcp,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["settings", "mcp"] }),
    onError: (err: any) => toast.error("Could not save", { description: err?.response?.data?.message ?? "Try again." })
  });
  const createCredential = useMutation({
    mutationFn: () =>
      settingsApi.createMcpCredential({
        name: newName.trim(),
        userId: newUserId,
        // Empty means "whatever the workspace allows" — the pre-existing behaviour, and still the
        // default. A listing can only ever narrow.
        ...(newTools.length ? { allowedTools: newTools } : {}),
        ...(newExpiry ? { expiresAt: new Date(newExpiry).toISOString() } : {})
      }),
    onSuccess: (created) => {
      setRevealedToken(created.token);
      setNewName("");
      setNewUserId("");
      setNewTools([]);
      setNewExpiry("");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "mcp"] }));
    },
    onError: (err: any) =>
      toast.error("Could not create credential", { description: err?.response?.data?.message ?? "Try again." })
  });
  const revokeCredential = useMutation({
    mutationFn: (id: string) => settingsApi.revokeMcpCredential(id),
    onSuccess: () => {
      toast.success("Credential revoked");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "mcp"] }));
    },
    onError: () => toast.error("Could not revoke", { description: "Try again." })
  });

  const settings = mcp.data;
  const connectionUrl = `${SERVER_ORIGIN || window.location.origin}/api/mcp`;
  const readTools = (settings?.tools ?? []).filter((t) => !t.mutating);
  const writeTools = (settings?.tools ?? []).filter((t) => t.mutating);
  const activeUsers = (users.data ?? []).filter((u) => u.status === "ACTIVE");

  const toggleTool = (tool: McpToolRow, enabled: boolean) => {
    // Sent as a full map, not a single key: the server replaces `toolOverrides` wholesale, so a
    // partial patch would silently clear every other tool's choice.
    const overrides: Record<string, boolean> = {};
    for (const t of settings?.tools ?? []) overrides[t.name] = t.override ?? t.defaultEnabled;
    overrides[tool.name] = enabled;
    update.mutate({ toolOverrides: overrides });
  };

  // ── The board's figures, from the one query the tab already runs.
  const enabled = settings?.enabled ?? false;
  const allowWrites = settings?.allowWrites ?? false;
  const toolsOn = (settings?.tools ?? []).filter((t) => (t.override ?? t.defaultEnabled) && (!t.mutating || allowWrites)).length;
  const liveCredentials = (settings?.credentials ?? []).filter((c) => !c.expiresAt || new Date(c.expiresAt) > new Date());
  const lastUse = liveCredentials.map((c) => c.lastUsedAt).filter((v): v is string => Boolean(v)).sort().at(-1) ?? null;
  const sections = useOpenSections(OPEN_KEY, ["endpoint"]);

  const endpoint = mcpEndpointVerdict(enabled, allowWrites);
  const tools = mcpToolsVerdict(enabled, toolsOn, settings?.tools.length);
  const credentials = mcpCredentialsVerdict(enabled, liveCredentials.length, Boolean(settings));
  const board: BoardEntry[] = [
    { id: "endpoint", name: "Endpoint", blurb: "The switch, the write latch and the URL a client connects to.", Icon: McpMark, value: endpoint.value, state: endpoint.state, stateLabel: endpoint.label },
    { id: "tools", name: "Tools", blurb: "Which tools a client is offered; each still needs the acting person's permission.", Icon: Wrench, value: tools.value, state: tools.state, stateLabel: tools.label },
    {
      id: "credentials",
      name: "Credentials",
      blurb: lastUse ? `Last used ${agoLabel(lastUse)}.` : "Bearer tokens, each bound to one person.",
      Icon: KeyRound,
      value: credentials.value,
      state: credentials.state,
      stateLabel: credentials.label
    }
  ];
  const shell = (id: string) => {
    const e = board.find((b) => b.id === id)!;
    return { id, prefix: PREFIX, name: e.name, blurb: e.blurb, state: e.state, stateLabel: e.stateLabel, Icon: e.Icon, value: e.value, open: sections.isOpen(id), onToggle: () => sections.toggle(id) };
  };

  if (mcp.isLoading) return <Skeleton className="h-40 w-full" />;
  if (mcp.isError && !mcp.data) {
    return (
      <Alert variant="warning">
        <AlertTriangle className="h-4 w-4" />
        <AlertTitle>MCP policy could not be loaded</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-2">
          <span>Endpoint and tool status are unknown. Retry before changing external access.</span>
          <Button size="sm" variant="outline" onClick={() => mcp.refetch()}>Retry</Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="grid gap-4">
      <SectionBoard
        title="MCP server"
        summary={mcpSummary(enabled, allowWrites)}
        entries={board}
        onPick={(id) => sections.reveal(id, PREFIX)}
      />

      <SettingsSection
        {...shell("endpoint")}
        actions={
          <Switch
            id="mcp-enabled"
            aria-label={enabled ? "Switch the MCP endpoint off" : "Switch the MCP endpoint on"}
            checked={enabled}
            disabled={readOnly || update.isPending}
            onCheckedChange={(v) => update.mutate({ enabled: v })}
          />
        }
      >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            {/* The same MCP mark the landing page's connector diagram uses — this workspace
                exposed as tools, drawn as a plug going into a socket. */}
            <McpMark className="h-4 w-4 text-primary" />
            MCP server
          </CardTitle>
          <CardDescription>
            Lets an external AI client — Claude Desktop, Claude Code, the Anthropic MCP connector, a
            managed agent — read and act on this workspace over the Model Context Protocol. Every
            call runs as the specific person its credential was issued to and is refused anything
            that person could not do in the app. Off by default; the switch is in the header above.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {mcp.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <>
              <div className="flex items-start gap-3 rounded-md border border-warning/40 bg-warning/5 p-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <p className="text-xs text-muted-foreground">
                  <span className="font-semibold text-warning">Read this before enabling a write tool.</span> Tickets in
                  this workspace can be created from inbound email and chat messages, so their titles, descriptions and
                  comments may be written by people outside your organisation. An AI client reads that text. Instructions
                  hidden inside it can try to make the model call a tool. Keep the server read-only unless you have a
                  reason not to, and enable write tools one at a time.
                </p>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
              <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                <Switch
                  id="mcp-writes"
                  checked={settings?.allowWrites ?? false}
                  disabled={readOnly || update.isPending}
                  onCheckedChange={(allowWrites) => update.mutate({ allowWrites })}
                />
                <div className="grid gap-0.5">
                  <Label htmlFor="mcp-writes" className={readOnly ? "" : "cursor-pointer"}>
                    Allow write tools
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    The one switch that stops an AI client changing anything. While off, no write tool is offered or
                    accepted, whatever the individual toggles below say.
                  </p>
                </div>
              </div>

              <div className="grid content-start gap-1.5">
                <Label>Connection URL</Label>
                <CopyableSecret value={connectionUrl} />
                <p className="text-xs text-muted-foreground">
                  Paste this into your client as an HTTP (streamable) MCP server, with a credential below as the bearer
                  token.
                </p>
              </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      </SettingsSection>

      {!mcp.isLoading && (
        <SettingsSection {...shell("tools")}>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tools</CardTitle>
            <CardDescription>
              Each tool is offered to the client only if it is on here AND the acting user holds the permission it
              names. Read tools are on by default; write tools are not, and a write tool added by a future release
              arrives switched off.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 xl:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Read</p>
              {readTools.map((tool) => (
                <ToolRow
                  key={tool.name}
                  tool={tool}
                  readOnly={readOnly}
                  writesAllowed={settings?.allowWrites ?? false}
                  onToggle={(enabled) => toggleTool(tool, enabled)}
                />
              ))}
            </div>
            <div className="grid content-start gap-1.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Write</p>
              {writeTools.map((tool) => (
                <ToolRow
                  key={tool.name}
                  tool={tool}
                  readOnly={readOnly}
                  writesAllowed={settings?.allowWrites ?? false}
                  onToggle={(enabled) => toggleTool(tool, enabled)}
                />
              ))}
            </div>
          </CardContent>
        </Card>
        </SettingsSection>
      )}

      {!mcp.isLoading && (
        <SettingsSection {...shell("credentials")}>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRound className="h-4 w-4 text-primary" />
              Credentials
            </CardTitle>
            <CardDescription>
              A credential is bound to one person and carries exactly their permissions — issue it to the individual who
              will use the AI client, not to an admin account "so it works". Revoking is immediate.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {revealedToken && (
              <div className="grid gap-1.5 rounded-md border border-warning/40 bg-warning/5 p-3">
                <p className="text-xs font-semibold text-warning">Copy this token now — it won't be shown again.</p>
                <CopyableSecret value={revealedToken} />
                <SecretCopied onDone={() => setRevealedToken(null)} />
              </div>
            )}

            <div className="grid gap-1.5">
              {(settings?.credentials ?? []).map((c) => (
                <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
                  <span className="font-medium">{c.name}</span>
                  <code className="text-xs text-muted-foreground">{c.tokenPrefix}…</code>
                  <Badge variant="muted">
                    acts as {c.actingAs.name} ({c.actingAs.role})
                  </Badge>
                  {/* A narrowed credential must not look identical to an unrestricted one — that
                      is the difference between a limit somebody relies on and one nobody trusts. */}
                  {c.allowedTools && (
                    <Badge variant="outline" title={c.allowedTools.join(", ")}>
                      {c.allowedTools.length} tool{c.allowedTools.length === 1 ? "" : "s"} only
                    </Badge>
                  )}
                  {c.expiresAt && (
                    <Badge variant={new Date(c.expiresAt) <= new Date() ? "destructive" : "outline"}>
                      {new Date(c.expiresAt) <= new Date()
                        ? "Expired"
                        : `Expires ${new Date(c.expiresAt).toLocaleDateString()}`}
                    </Badge>
                  )}
                  <span className="ml-auto text-xs text-muted-foreground">
                    {c.lastUsedAt ? `Last used ${new Date(c.lastUsedAt).toLocaleString()}` : "Never used"}
                  </span>
                  {!readOnly && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 text-destructive"
                      onClick={() => askOnPhone(`Revoke the credential ${c.name}?`, () => revokeCredential.mutate(c.id), { yes: "Revoke" })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
              {(settings?.credentials ?? []).length === 0 && (
                <EmptyState compact title="No MCP credentials yet" />
              )}
            </div>

            {!readOnly && (
              <div className="flex flex-wrap gap-2">
                {users.isError && (
                  <Alert variant="warning" className="basis-full">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>People could not be loaded</AlertTitle>
                    <AlertDescription className="flex flex-wrap items-center gap-2">
                      <span>Retry before issuing a credential tied to a specific person.</span>
                      <Button size="sm" variant="outline" onClick={() => users.refetch()}>Retry people</Button>
                    </AlertDescription>
                  </Alert>
                )}
                <Input
                  className="min-w-48 flex-1"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Credential name (e.g. Priya's Claude Desktop)"
                />
                <Select value={newUserId} onValueChange={setNewUserId}>
                  <SelectTrigger className="w-64" disabled={users.isLoading || users.isError}>
                    <SelectValue placeholder="Acts as…" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeUsers.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.name} — {u.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  type="date"
                  className="w-40"
                  value={newExpiry}
                  onChange={(e) => setNewExpiry(e.target.value)}
                  aria-label="Expires on (optional)"
                  title="Expires on — leave blank for a credential that never expires"
                />
                <Button
                  size="sm"
                  disabled={!newName.trim() || !newUserId || users.isLoading || users.isError || createCredential.isPending}
                  onClick={() => createCredential.mutate()}
                >
                  <Plus className="h-4 w-4" />
                  Issue
                </Button>
              </div>
            )}

            {/*
              Tool narrowing. Left blank this behaves exactly as it always has — the credential can
              use whatever the workspace allows. Ticking anything turns it into an intersection:
              the tool must be enabled by the workspace AND ticked here, so this can only ever take
              authority away. That is what makes it safe to hand a model a credential belonging to
              somebody with admin powers.
            */}
            {!readOnly && (
              <div className="rounded-md border bg-muted/30 p-2.5">
                <p className="text-xs font-medium">Limit this credential to certain tools</p>
                <p className="mb-2 text-[11px] text-muted-foreground">
                  Leave everything unticked to let it use whatever this workspace allows. Ticking narrows it — it can
                  never grant more than the person it acts as already has.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(mcp.data?.tools ?? []).map((tool: McpToolRow) => {
                    const picked = newTools.includes(tool.name);
                    return (
                      <button
                        key={tool.name}
                        type="button"
                        aria-pressed={picked}
                        onClick={() =>
                          setNewTools((prev) => (picked ? prev.filter((n) => n !== tool.name) : [...prev, tool.name]))
                        }
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[11px] transition",
                          picked ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:border-primary/50"
                        )}
                      >
                        {tool.name}
                        {tool.mutating ? " ✎" : ""}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
        </SettingsSection>
      )}
    </div>
  );
}
