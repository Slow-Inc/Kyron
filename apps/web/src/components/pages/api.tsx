import type { ApiEndpointPlan, ApiEnvironment, ReadinessEvidence } from "@kyron/contracts";
import { useState } from "react";
import { copyText } from "../../lib/copy-text";
import { DeleteButton } from "../delete-button";
import { ArrowSquareOutIcon } from "../icons";
import { ENVIRONMENT_LABELS, READINESS_STATUS } from "../statuses";
import {
  Button,
  EmptyState,
  Field,
  fieldClass,
  Panel,
  SectionTitle,
  StatusBadge,
  sourceClass,
  Tag,
  Time,
} from "../ui";
import { useAccountData } from "../use-account-data";
import type { PageProps, ProjectPageProps } from "../use-workspace";
import { ApiPlanForm } from "../work-forms";

/** The part of the readiness report that this page shows. */
interface ReadinessReport {
  targetEnvironment: ApiEnvironment;
  byEnvironment: Partial<Record<ApiEnvironment, { evidence: ReadinessEvidence[] }>>;
}

type SnippetTab = "curl" | "fetch" | "response";

/** The plans are for the team's own API, which has its own address and its own sign-in. */
const PLACEHOLDER_BASE = "https://your-api.example.com";

/** Text that a shell reads as it is, also when a path has $ or a quote in it. */
const shellQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The address without its last slash, or null when a path cannot follow it. */
function readBaseUrl(text: string): string | null {
  const value = text.trim();
  if (!URL.canParse(value)) return null;
  const { protocol, username, password } = new URL(value);
  // A path is added at the end, and the browser refuses to call an address with a password.
  if (!/^https?:$/.test(protocol) || /[?#]/.test(value) || username || password) return null;
  return value.replace(/\/+$/, "");
}

function samplePayloadFor(plan: ApiEndpointPlan): Record<string, unknown> | null {
  if (plan.method === "GET" || plan.method === "DELETE") return null;
  if (plan.path.includes("auth/session")) {
    return { email: "lead@example.com" };
  }
  return {
    projectId: plan.projectId,
    environment: plan.environment,
  };
}

function buildCurlSnippet(baseUrl: string, plan: ApiEndpointPlan): string {
  const url = `${baseUrl}${plan.path}`;
  const body = samplePayloadFor(plan);
  const lines = [
    `curl -X ${plan.method} ${shellQuote(url)} \\`,
    `  -H "Authorization: Bearer $API_TOKEN" \\`,
    `  -H "Accept: application/json"`,
  ];
  if (body) {
    lines[lines.length - 1] += " \\";
    lines.push(`  -H "Content-Type: application/json" \\`);
    lines.push(`  -d ${shellQuote(JSON.stringify(body))}`);
  }
  return lines.join("\n");
}

function buildFetchSnippet(baseUrl: string, plan: ApiEndpointPlan): string {
  const url = `${baseUrl}${plan.path}`;
  const body = samplePayloadFor(plan);
  const headers = body
    ? `{\n    authorization: \`Bearer \${token}\`,\n    "content-type": "application/json",\n  }`
    : `{\n    authorization: \`Bearer \${token}\`,\n  }`;
  return [
    `const response = await fetch(${JSON.stringify(url)}, {`,
    `  method: "${plan.method}",`,
    `  headers: ${headers},`,
    ...(body ? [`  body: JSON.stringify(${JSON.stringify(body, null, 2)}),`] : []),
    `});`,
    `const data = await response.json();`,
  ].join("\n");
}

function buildSampleResponse(plan: ApiEndpointPlan): string {
  if (plan.path.includes("projects")) {
    return JSON.stringify(
      {
        projects: [
          {
            id: plan.projectId,
            environment: plan.environment,
            readiness: plan.readiness,
          },
        ],
      },
      null,
      2,
    );
  }
  if (plan.path.includes("auth/session")) {
    return JSON.stringify(
      {
        token: "<signed-session-token>",
        user: { id: "user-lead", email: "lead@example.com", displayName: "Mina Lead" },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      ok: plan.readiness === "ready",
      endpoint: `${plan.method} ${plan.path}`,
      environment: plan.environment,
      version: plan.version,
    },
    null,
    2,
  );
}

export function ApiPage({ workspace, views }: ProjectPageProps) {
  const { succeed, fail, formDrafts, setFormDraft } = workspace;
  const baseText = formDrafts["api-base"]?.url ?? "";
  const baseUrl = readBaseUrl(baseText);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("curl");
  const [trial, setTrial] = useState<{
    /** The method and the address that were called. */
    call: string;
    planId: string;
    status: number;
    body: string;
  } | null>(null);
  const [tryingPlanId, setTryingPlanId] = useState<string | null>(null);

  const selectedPlan =
    views.apiPlans.find((plan) => plan.id === selectedPlanId) ?? views.apiPlans[0] ?? null;
  const shownTrial =
    trial?.planId === selectedPlan?.id &&
    trial?.call === `${selectedPlan?.method} ${baseUrl}${selectedPlan?.path}`
      ? trial
      : null;

  if (views.viewState.api === "empty") {
    return (
      <div className="space-y-6">
        <ApiPlanForm workspace={workspace} views={views} />
        <EmptyState title="ยังไม่มีแผน API ในโครงการนี้">
          เมื่อทีมเพิ่มแผน API ความพร้อมของแต่ละสภาพแวดล้อมจะแสดงที่นี่
        </EmptyState>
      </div>
    );
  }

  const snippetText = selectedPlan
    ? snippetTab === "curl"
      ? buildCurlSnippet(baseUrl ?? PLACEHOLDER_BASE, selectedPlan)
      : snippetTab === "fetch"
        ? buildFetchSnippet(baseUrl ?? PLACEHOLDER_BASE, selectedPlan)
        : buildSampleResponse(selectedPlan)
    : "";

  const copySnippet = async () => {
    if (await copyText(snippetText)) succeed("คัดลอกตัวอย่างโค้ดแล้ว");
    else fail("คัดลอกไม่สำเร็จ กรุณาเลือกข้อความแล้วคัดลอกเอง");
  };

  const tryPlan = async (plan: ApiEndpointPlan) => {
    if (!baseUrl) return;
    const url = `${baseUrl}${plan.path}`;
    setTryingPlanId(plan.id);
    setTrial(null);
    try {
      // Without the KYRON sign-in or any cookie, because this is another service.
      const res = await fetch(url, {
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Keep plain text when response is not JSON.
      }
      setTrial({
        call: `${plan.method} ${url}`,
        planId: plan.id,
        status: res.status,
        body: formatted,
      });
    } catch {
      fail(`เรียก ${plan.path} ไม่สำเร็จ ตรวจที่อยู่ และตรวจว่า API อนุญาตให้เว็บนี้เรียก (CORS)`);
    } finally {
      setTryingPlanId(null);
    }
  };

  return (
    <div className="space-y-6">
      <ApiPlanForm workspace={workspace} views={views} />
      <Panel className="overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">ความพร้อมของ API แต่ละเส้นทาง (กดเพื่อดูตัวอย่างการใช้งาน)</caption>
          <thead>
            <tr>
              <th scope="col">เส้นทาง</th>
              <th scope="col" className="hidden sm:table-cell">
                สภาพแวดล้อม
              </th>
              <th scope="col" className="hidden text-right sm:table-cell">
                เวอร์ชัน
              </th>
              <th scope="col">ความพร้อม</th>
            </tr>
          </thead>
          <tbody>
            {views.apiPlans.map((plan) => {
              const isSelected = selectedPlan?.id === plan.id;
              return (
                <tr key={plan.id} className={isSelected ? "bg-action-soft/40" : undefined}>
                  <th scope="row" className="font-mono">
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedPlanId(plan.id)}
                      className="min-h-11 w-full text-left font-mono pointer-fine:min-h-10 hover:text-action-text focus-visible:underline"
                    >
                      {plan.method} {plan.path}
                    </button>
                    <span className="mt-1 block font-sans text-xs font-normal text-muted sm:hidden">
                      {ENVIRONMENT_LABELS[plan.environment] ?? plan.environment} เวอร์ชัน{" "}
                      {plan.version}
                    </span>
                  </th>
                  <td className="hidden sm:table-cell">
                    {ENVIRONMENT_LABELS[plan.environment] ?? plan.environment}
                  </td>
                  <td className="hidden text-right tabular-nums sm:table-cell">{plan.version}</td>
                  <td>
                    <StatusBadge meta={READINESS_STATUS[plan.readiness]} value={plan.readiness} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>

      {selectedPlan && (
        <Panel className="space-y-5 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone="action">{selectedPlan.method}</Tag>
                <span className="font-mono text-sm font-semibold">{selectedPlan.path}</span>
                <Tag>
                  {ENVIRONMENT_LABELS[selectedPlan.environment] ?? selectedPlan.environment}
                </Tag>
              </div>
              <SectionTitle>ตัวอย่างการใช้งานและหลักฐานความพร้อม</SectionTitle>
            </div>
            <StatusBadge
              meta={READINESS_STATUS[selectedPlan.readiness]}
              value={selectedPlan.readiness}
            />
          </div>

          <div className="flex flex-wrap gap-3">
            <ApiPlanForm
              key={selectedPlan.id}
              workspace={workspace}
              views={views}
              plan={selectedPlan}
            />
            <DeleteButton
              workspace={workspace}
              path={`api-plans/${selectedPlan.id}`}
              label="ลบแผน API"
              title={`${selectedPlan.method} ${selectedPlan.path}`}
              seen={{ version: selectedPlan.version }}
              consequence="หลักฐานความพร้อมของแผนนี้จะถูกลบไปด้วย"
            />
          </div>

          <div className="space-y-3">
            <Field id="api-base-url" label="ที่อยู่ API ของทีม (ไม่บังคับ)" className="max-w-xl">
              <input
                id="api-base-url"
                type="url"
                inputMode="url"
                placeholder={PLACEHOLDER_BASE}
                value={baseText}
                onChange={(event) => setFormDraft("api-base", { url: event.target.value })}
                aria-describedby="api-base-url-hint"
                className={fieldClass}
              />
              <p id="api-base-url-hint" className="text-xs text-muted">
                ใช้เติมในตัวอย่างโค้ด และทดลองเรียกเส้นทาง GET จากเบราว์เซอร์นี้โดยไม่ส่งบัญชี KYRON ไปด้วย
              </p>
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <fieldset className="flex flex-wrap gap-2">
                <legend className="sr-only">รูปแบบตัวอย่าง API</legend>
                {(
                  [
                    ["curl", "cURL"],
                    ["fetch", "TypeScript fetch"],
                    ["response", "โครง Response (สมมติ)"],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    variant={snippetTab === key ? "primary" : "secondary"}
                    aria-pressed={snippetTab === key}
                    onClick={() => setSnippetTab(key)}
                  >
                    {label}
                  </Button>
                ))}
              </fieldset>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void copySnippet()}>คัดลอกโค้ด</Button>
                {selectedPlan.method === "GET" && (
                  <Button
                    variant="primary"
                    busy={tryingPlanId === selectedPlan.id}
                    disabled={!baseUrl || tryingPlanId !== null}
                    onClick={() => void tryPlan(selectedPlan)}
                  >
                    ทดลองเรียก API
                  </Button>
                )}
              </div>
            </div>

            <pre className="overflow-x-auto rounded-control border border-line bg-sunken p-4 font-mono text-xs leading-relaxed text-text">
              <code>{snippetText}</code>
            </pre>

            {shownTrial && (
              <div className="space-y-2 rounded-control border border-line p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium">ผลลัพธ์จากการทดลองเรียกจริง</span>
                  <Tag tone={shownTrial.status < 400 ? "success" : "danger"}>
                    HTTP {shownTrial.status}
                  </Tag>
                </div>
                <pre className="max-h-60 overflow-auto rounded bg-sunken p-3 font-mono text-xs">
                  <code>{shownTrial.body}</code>
                </pre>
              </div>
            )}
          </div>

          <PlanEvidence workspace={workspace} plan={selectedPlan} />
        </Panel>
      )}
    </div>
  );
}

/** What shows that the plan is ready in the environment that it is for. */
function PlanEvidence({ workspace, plan }: PageProps & { plan: ApiEndpointPlan }) {
  const { data, failed } = useAccountData<ReadinessReport>(
    { workspace },
    `/api/v1/projects/${plan.projectId}/api-plans/${plan.id}/readiness`,
  );
  const evidence = data?.byEnvironment[data.targetEnvironment]?.evidence ?? [];
  return (
    <div className="space-y-2 border-t border-line pt-4 text-sm">
      <h3 className="font-semibold">หลักฐานความพร้อม (Readiness Evidence)</h3>
      {evidence.length > 0 ? (
        <ul className="space-y-2">
          {evidence.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2 text-xs"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
                <Tag>{item.stage}</Tag>
                <span className="text-muted">{item.sourceType}</span>
                {/^https?:\/\//i.test(item.sourceRef) ? (
                  <a href={item.sourceRef} target="_blank" rel="noreferrer" className={sourceClass}>
                    {item.sourceRef}
                    <ArrowSquareOutIcon aria-hidden className="size-3.5 shrink-0" />
                  </a>
                ) : (
                  <span className="font-mono">{item.sourceRef}</span>
                )}
              </div>
              <span className="text-muted">
                <Time value={item.observedAt} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">
          {failed
            ? "โหลดหลักฐานไม่สำเร็จ กดรีเฟรชข้อมูลเพื่อลองใหม่"
            : data
              ? "ยังไม่มีหลักฐานการตรวจรับสำหรับเส้นทางนี้"
              : "กำลังโหลดหลักฐานความพร้อม..."}
        </p>
      )}
    </div>
  );
}
