"use client";

import Link from "next/link";
import { useState } from "react";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Field,
  Input,
  PageHeader,
  Section,
  Table,
  Textarea,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";

interface ImportResult {
  summary: {
    dry_run: boolean;
    total_rows: number;
    created: number;
    valid: number;
    errors: number;
    duplicates: number;
    ignored_columns: string[];
  };
  rows: {
    row: number;
    status: "created" | "valid" | "error" | "duplicate";
    messages: string[];
    lead_id?: string;
  }[];
}

const COLUMNS =
  "first_name, last_name, company_name, email, phone, job_title, website, source, industry, city, state_code, description";
const TONE = { created: "success", valid: "info", error: "danger", duplicate: "warning" } as const;

/** Two steps: check the file (dry run, nothing saved), then import the valid rows. */
export default function ImportLeadsPage() {
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [source, setSource] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const { busy, error, run } = useSubmit();

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 900_000) {
      setResult(null);
      setCsv("");
      setFileName("");
      setTooLarge(true);
      return;
    }
    setTooLarge(false);
    setFileName(file.name);
    setCsv(await file.text());
    setResult(null);
  }
  async function submit(dryRun: boolean) {
    const res = await run(() =>
      apiPost<ImportResult>("/leads/import", { csv, dry_run: dryRun, source: source || null }),
    );
    if (res) setResult(res);
  }
  const done = result && !result.summary.dry_run;

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/leads">Leads</Link> / Import
      </div>
      <PageHeader
        title="Import leads"
        description="Upload a CSV file. Check it first; nothing is saved until you import."
      />
      <Section title="1. Choose a file">
        {tooLarge ? (
          <Alert>The file is larger than 900 KB. Split it into smaller files (up to 1,000 rows each).</Alert>
        ) : null}
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          The first row must be a header. Recognised columns: {COLUMNS}. Only <strong>first_name</strong> is
          required. Rows whose email or phone matches an open lead or contact are skipped as duplicates.
        </p>
        <Field label="CSV file" htmlFor="import_file">
          <Input
            id="import_file"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </Field>
        <Field label="Or paste CSV text" htmlFor="import_text">
          <Textarea
            id="import_text"
            rows={5}
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setFileName("");
              setResult(null);
            }}
            placeholder={
              "first_name,last_name,email,phone,company_name\nAsha,Rao,asha@example.in,+91 98450 00000,Rao Exports"
            }
          />
        </Field>
        <Field
          label="Source for these leads"
          htmlFor="import_source"
          hint="Used when a row has no source, e.g. trade show Dec 2026"
        >
          <Input id="import_source" value={source} onChange={(e) => setSource(e.target.value)} />
        </Field>
        {error ? <Alert>{error}</Alert> : null}
        <Actions>
          <Button
            onClick={() => void submit(true)}
            disabled={!csv.trim() || Boolean(done)}
            loading={busy && !result}
          >
            Check file{fileName ? ` (${fileName})` : ""}
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit(false)}
            disabled={!result || !result.summary.dry_run || result.summary.valid === 0}
            loading={busy && Boolean(result)}
          >
            Import{" "}
            {result?.summary.dry_run
              ? `${result.summary.valid} lead${result.summary.valid === 1 ? "" : "s"}`
              : ""}
          </Button>
        </Actions>
      </Section>

      {result ? (
        <Section title={done ? "2. Import finished" : "2. Check results"}>
          <Alert tone={done ? "success" : "info"}>
            {result.summary.total_rows} rows:{" "}
            {done ? `${result.summary.created} imported` : `${result.summary.valid} ready to import`},{" "}
            {result.summary.duplicates} duplicates, {result.summary.errors} with errors.
            {result.summary.ignored_columns.length
              ? ` Ignored columns: ${result.summary.ignored_columns.join(", ")}.`
              : ""}
            {done ? (
              <>
                {" "}
                <Link href="/leads">View leads</Link>
              </>
            ) : null}
          </Alert>
          <Table
            label="Rows"
            head={
              <tr>
                <th>Row</th>
                <th>Result</th>
                <th>Details</th>
              </tr>
            }
          >
            {result.rows
              .filter((r) => r.status === "error" || r.status === "duplicate" || done)
              .map((r) => (
                <tr key={r.row}>
                  <td className="num">{r.row}</td>
                  <td>
                    <Badge tone={TONE[r.status]}>{r.status}</Badge>
                  </td>
                  <td>
                    {r.lead_id ? <Link href={`/leads/${r.lead_id}`}>Open lead</Link> : r.messages.join("; ")}
                  </td>
                </tr>
              ))}
          </Table>
        </Section>
      ) : null}
    </>
  );
}
