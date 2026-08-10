export type GovernanceLevel = "controlled-write" | "approval-mediated" | "observe-only";

export interface AdapterCapabilities {
  streaming: boolean;
  steering: boolean;
  customTools: boolean;
  controlledWrites: boolean;
  readOnlyAnalysis: boolean;
}

export interface AdapterManifest {
  id: string;
  name: string;
  version: string;
  protocolVersion: "1";
  governanceLevel: GovernanceLevel;
  capabilities: AdapterCapabilities;
}

export interface AdapterStatus {
  available: boolean;
  authenticated: boolean;
  detail: string;
  model?: string;
}

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details?: Record<string, unknown>;
  isError?: boolean;
};

export interface AgentTool<T = unknown> {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  strict?: boolean;
  execute(
    toolCallId: string,
    params: T,
    onUpdate?: (result: ToolResult) => void,
    context?: unknown,
    signal?: AbortSignal,
  ): Promise<ToolResult>;
}

export interface AdapterSessionInput {
  cwd: string;
  mode: "understand" | "execute" | "review";
  systemPrompt: string;
  tools: AgentTool[];
  readTools: string[];
  onEvent(event: AdapterEvent): void;
}

export type AdapterEvent = {
  type: "session.started" | "session.ended" | "turn.started" | "turn.ended" | "message.delta" | "tool.started" | "tool.updated" | "tool.ended" | "notice";
  data: Record<string, unknown>;
  raw?: unknown;
};

export interface AgentSession {
  readonly id: string;
  run(prompt: string): Promise<string>;
  steer(message: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): Promise<void>;
}

export interface AgentAdapter {
  readonly manifest: AdapterManifest;
  detect(): Promise<AdapterStatus>;
  createSession(input: AdapterSessionInput): Promise<AgentSession>;
}

export interface ChangeBudget {
  files: number;
  additions: number;
  deletions: number;
}

export interface IntentAmbiguity {
  id: string;
  question: string;
  whyItMatters: string;
  options: string[];
  recommended?: string;
  blocking: boolean;
  answer?: string;
}

export interface IntentContract {
  summary: string;
  goals: string[];
  nonGoals: string[];
  assumptions: string[];
  ambiguities: IntentAmbiguity[];
  acceptanceCriteria: string[];
  invariants: string[];
  likelyFiles: string[];
  repositorySignals: string[];
  confidence: number;
  confirmedAt?: string;
}

export interface ChangeContract {
  requirement: string;
  allowedFiles: string[];
  protectedFiles: string[];
  mustNotChange: string[];
  budget: ChangeBudget;
  verificationCommands: string[];
  /** Exact paths approved after the original contract was confirmed. */
  approvedFiles: string[];
}

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  status: "added" | "modified" | "deleted" | "renamed";
}

export interface DiffSnapshot {
  patch: string;
  files: DiffFile[];
  additions: number;
  deletions: number;
}

export interface VerificationEvidence {
  id: string;
  command: string;
  reason: string;
  exitCode: number;
  output: string;
  durationMs: number;
  createdAt: string;
}

export type FindingSeverity = "blocker" | "high" | "medium" | "low" | "info";

export interface Finding {
  id: string;
  ruleId: string;
  severity: FindingSeverity;
  title: string;
  description: string;
  evidence: string[];
  recommendation: string;
  path?: string;
}

export interface ReviewReport {
  readiness: "ready" | "needs-attention" | "blocked";
  score: number;
  summary: string;
  executionFlow: string[];
  changedFiles: Array<{ path: string; reason: string }>;
  unchanged: string[];
  findings: Finding[];
  verification: VerificationEvidence[];
  reviewerQuestions: string[];
  oralBrief: string;
  markdown: string;
}

export interface ApprovalRequest {
  id: string;
  kind: "scope" | "protected-file" | "custom-policy";
  target: string;
  reason: string;
  policyReason: string;
  createdAt: string;
}

export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
}

export type PatchPilotEventType =
  | AdapterEvent["type"]
  | "task.started"
  | "task.completed"
  | "task.failed"
  | "intent.ready"
  | "intent.confirmed"
  | "change.proposed"
  | "change.applied"
  | "policy.blocked"
  | "approval.requested"
  | "approval.resolved"
  | "verification.started"
  | "verification.completed"
  | "review.completed"
  | "patch.applied"
  | "patch.discarded";

export interface PatchPilotEvent {
  id: string;
  taskId: string;
  type: PatchPilotEventType;
  createdAt: string;
  data: Record<string, unknown>;
  raw?: unknown;
}

export interface RunResult {
  taskId: string;
  diff: DiffSnapshot;
  verification: VerificationEvidence[];
  review: ReviewReport;
}

export interface CreateTaskInput {
  cwd: string;
  requirement: string;
}

export interface ConfirmIntentOptions {
  answers?: Record<string, string>;
  allowedFiles?: string[];
  protectedFiles?: string[];
  mustNotChange?: string[];
  budget?: Partial<ChangeBudget>;
  verificationCommands?: string[];
}

export interface RunOptions {
  approvalHandler?: (request: ApprovalRequest) => Promise<ApprovalDecision> | ApprovalDecision;
  approvalTimeoutMs?: number;
  autoVerify?: boolean;
}

export interface PatchPilotOptions {
  adapter: AgentAdapter;
  dataDirectory?: string;
  defaultProtectedFiles?: string[];
  defaultBudget?: Partial<ChangeBudget>;
  writeGuards?: WriteGuard[];
  inspectors?: PatchInspector[];
  onEvent?: (event: PatchPilotEvent) => void;
}

export interface WriteGuardContext {
  path: string;
  reason: string;
  contract: Readonly<ChangeContract>;
}

export type WriteGuardDecision =
  | { action: "allow" }
  | { action: "deny" | "approval"; reason: string };

export interface WriteGuard {
  id: string;
  evaluate(context: WriteGuardContext): WriteGuardDecision | Promise<WriteGuardDecision>;
}

export interface InspectionContext {
  requirement: string;
  contract: Readonly<ChangeContract>;
  diff: Readonly<DiffSnapshot>;
  verification: ReadonlyArray<VerificationEvidence>;
}

export interface PatchInspector {
  id: string;
  inspect(context: InspectionContext): Finding[] | Promise<Finding[]>;
}
