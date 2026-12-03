/**
 * P036 ShellFootprint — top input area (T011, PROJECT_BOOK.md §5.1).
 *
 * Shell choice, working directory, command text box, collapsible
 * variable-snapshot panel and the "分析影响" button. Submitting only
 * sends the input to POST /api/analyze for display; it never executes
 * the command, and nothing typed here is persisted (no localStorage,
 * no logging — see ./api.ts).
 *
 * Variables are an explicit snapshot only (one KEY=VALUE per line,
 * at most 32): the analyser never reads the host environment, and
 * this panel says so next to the field.
 */

import type { AnalyzeInput, PlatformKind, ShellKind } from "../core/types.js";

export interface InputValues {
  shell: ShellKind;
  platform: PlatformKind;
  cwd: string;
  command: string;
  variablesText: string;
}

export const MAX_VARIABLES = 32;

export interface ParsedVariables {
  variables: Record<string, string>;
  error: string | null;
}

/**
 * Parse the variables textarea (one KEY=VALUE per line, blank lines
 * ignored). Returns a fixed error string on a malformed line or on
 * more than 32 entries; the caller must not send the request then.
 */
export function parseVariables(text: string): ParsedVariables {
  const variables: Record<string, string> = {};
  let count = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      return { variables: {}, error: `变量行格式错误（应为 KEY=VALUE）：${line}` };
    }
    const key = line.slice(0, eq).trim();
    if (key === "") {
      return { variables: {}, error: `变量行格式错误（应为 KEY=VALUE）：${line}` };
    }
    count += 1;
    if (count > MAX_VARIABLES) {
      return { variables: {}, error: `变量最多 ${MAX_VARIABLES} 项` };
    }
    variables[key] = line.slice(eq + 1);
  }
  return { variables, error: null };
}

/** Build the API input from validated form values. */
export function buildAnalyzeInput(values: InputValues): AnalyzeInput {
  const { variables } = parseVariables(values.variablesText);
  const input: AnalyzeInput = {
    shell: values.shell,
    command: values.command,
    cwd: values.cwd,
    platform: values.platform,
  };
  if (Object.keys(variables).length > 0) input.variables = variables;
  return input;
}

interface InputPanelProps {
  values: InputValues;
  onChange: (values: InputValues) => void;
  onAnalyze: () => void;
  analyzing: boolean;
  formError: string | null;
}

export function InputPanel({
  values,
  onChange,
  onAnalyze,
  analyzing,
  formError,
}: InputPanelProps): React.ReactElement {
  const set = (patch: Partial<InputValues>): void => {
    onChange({ ...values, ...patch });
  };
  return (
    <section className="input-panel" aria-label="命令输入">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onAnalyze();
        }}
      >
        <div className="input-row">
          <label>
            Shell
            <select
              value={values.shell}
              onChange={(event) => set({ shell: event.target.value as ShellKind })}
              aria-label="Shell 选择"
            >
              <option value="bash">Bash</option>
              <option value="pwsh">PowerShell</option>
            </select>
          </label>
          <label>
            平台
            <select
              value={values.platform}
              onChange={(event) => set({ platform: event.target.value as PlatformKind })}
              aria-label="平台选择"
            >
              <option value="posix">POSIX</option>
              <option value="windows">Windows</option>
            </select>
          </label>
          <label className="cwd-field">
            工作目录
            <input
              type="text"
              value={values.cwd}
              onChange={(event) => set({ cwd: event.target.value })}
              placeholder="/home/sam/work"
              aria-label="工作目录"
              spellCheck={false}
            />
          </label>
        </div>
        <label className="command-field">
          命令
          <textarea
            value={values.command}
            onChange={(event) => set({ command: event.target.value })}
            placeholder="find ./tmp -type f -delete"
            rows={3}
            aria-label="命令文本"
            spellCheck={false}
          />
        </label>
        <details className="variables-panel">
          <summary>变量快照（可选，最多 {MAX_VARIABLES} 项）</summary>
          <p className="variables-hint">
            仅使用此处显式给出的变量；分析器不读取主机环境变量、不读取
            Shell 历史或 profile。每行一个，格式为 KEY=VALUE。
          </p>
          <textarea
            value={values.variablesText}
            onChange={(event) => set({ variablesText: event.target.value })}
            placeholder={"NAME=value\nDIR=./data"}
            rows={3}
            aria-label="变量快照，每行 KEY=VALUE"
            spellCheck={false}
          />
        </details>
        {formError !== null && (
          <p className="form-error" role="alert">
            {formError}
          </p>
        )}
        <button type="submit" className="analyze-button" disabled={analyzing}>
          {analyzing ? "分析中…" : "分析影响"}
        </button>
      </form>
    </section>
  );
}
