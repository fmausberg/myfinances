"use client";

import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { isProjectDescendant } from "@/lib/project";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import { PartnerCombobox } from "@/components/partner-combobox";
import { deleteProject, saveProject } from "./actions";

export type ProjectRow = {
  id: string; number: number; name: string; description: string | null; parentId: string | null; status: "ACTIVE" | "CLOSED";
  startDate: string | null; endDate: string | null;
  /** Teilnehmer, preselected when a line of the project is split. */
  participants: { id: string; name: string }[];
  /** Tree position and the path of names, e.g. "Immobilien › Wohnung". */
  depth: number; path: string;
  hasChildren: boolean; hasBookings: boolean;
  /** Lifetime totals including sub-projects, in cents: income and expenses positive, capital as Einlagen − Entnahmen. */
  income: number; expenses: number; capital: number;
  /** First and last booking day including sub-projects. */
  first: string | null; last: string | null;
};

const inputClass = "mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const shortDay = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const formatDay = (day: string) => shortDay.format(new Date(day + "T00:00:00Z"));

/** Report range of a project: its own period where set, otherwise the span of its bookings, otherwise the current year. */
function reportQuery(project: ProjectRow) {
  const year = new Date().getUTCFullYear();
  const from = project.startDate ?? project.first ?? `${year}-01-01`;
  const to = project.endDate ?? project.last ?? `${year}-12-31`;
  return new URLSearchParams({ from, to, project: project.id }).toString();
}

let participantKey = 0;

function ProjectForm({ project, parentId, projects, partners, onSaved, onCancel }: {
  project: ProjectRow | null;
  partners: PartnerOption[];
  /** Preset parent for a new sub-project. */
  parentId: string | null;
  projects: ProjectRow[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const prefix = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  // A project cannot move below itself or one of its sub-projects.
  const parents = project ? projects.filter((other) => !isProjectDescendant(other.id, project.id, projects)) : projects;
  const [participants, setParticipants] = useState<{ key: number; partner: PartnerChoice }[]>(
    () => (project?.participants ?? []).map((partner) => ({ key: participantKey++, partner: { id: partner.id } })),
  );
  const pendingPartners = participants.flatMap((item) => (item.partner && !("id" in item.partner) ? [item.partner] : []));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    data.set("participants", JSON.stringify(participants.flatMap((item) => (item.partner ? [item.partner] : []))));
    setError("");
    startTransition(async () => {
      try {
        const result = await saveProject(project?.id ?? null, data);
        if (result.error) setError(result.error);
        else onSaved();
      } catch {
        setError("Speichern nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  return (
    <section aria-labelledby={prefix + "-heading"} className="mt-6 rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
      <h2 id={prefix + "-heading"} className="text-lg font-semibold">{project ? "Projekt bearbeiten" : "Projekt anlegen"}</h2>
      <form onSubmit={submit} className="mt-5" aria-busy={pending}>
        <fieldset disabled={pending} className="space-y-5 disabled:opacity-60">
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor={prefix + "-name"} className="text-sm font-medium">Name *</label>
              <input id={prefix + "-name"} name="name" required maxLength={200} defaultValue={project?.name ?? ""} className={inputClass} autoFocus
                placeholder="z. B. Wohnung Musterstraße oder Kroatien 2026" />
            </div>
            <div>
              <label htmlFor={prefix + "-parent"} className="text-sm font-medium">Übergeordnetes Projekt</label>
              <select id={prefix + "-parent"} name="parentId" defaultValue={project ? project.parentId ?? "" : parentId ?? ""} className={inputClass}>
                <option value="">Keines (oberste Ebene)</option>
                {parents.map((other) => <option key={other.id} value={other.id}>{"  ".repeat(other.depth)}{other.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor={prefix + "-start"} className="text-sm font-medium">Beginn</label>
              <input id={prefix + "-start"} name="startDate" type="date" defaultValue={project?.startDate ?? ""} className={inputClass} />
            </div>
            <div>
              <label htmlFor={prefix + "-end"} className="text-sm font-medium">Ende</label>
              <input id={prefix + "-end"} name="endDate" type="date" defaultValue={project?.endDate ?? ""} className={inputClass} />
            </div>
            <div>
              <label htmlFor={prefix + "-status"} className="text-sm font-medium">Status</label>
              <select id={prefix + "-status"} name="status" defaultValue={project?.status ?? "ACTIVE"} className={inputClass}>
                <option value="ACTIVE">Aktiv</option>
                <option value="CLOSED">Abgeschlossen (nicht mehr für neue Buchungen angeboten)</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor={prefix + "-description"} className="text-sm font-medium">Beschreibung</label>
            <textarea id={prefix + "-description"} name="description" rows={3} maxLength={2000} defaultValue={project?.description ?? ""} className={inputClass} />
          </div>
          <div>
            <p id={prefix + "-participants"} className="text-sm font-medium">Teilnehmer</p>
            <p className="mt-1 text-xs text-slate-500">Z. B. die Freunde im Urlaub: Sie sind vorausgewählt, wenn du eine Zeile dieses Projekts aufteilst.</p>
            <ul aria-labelledby={prefix + "-participants"} className="mt-2 space-y-2">
              {participants.map((item, index) => <li key={item.key} className="flex items-center gap-2">
                <div className="flex-1">
                  <PartnerCombobox label={`Teilnehmer ${index + 1}`} partners={partners} pending={pendingPartners} value={item.partner}
                    onChange={(partner) => setParticipants((current) => current.map((other) => (other.key === item.key ? { ...other, partner } : other)))} />
                </div>
                <button type="button" aria-label={`Teilnehmer ${index + 1} entfernen`} onClick={() => setParticipants((current) => current.filter((other) => other.key !== item.key))}
                  className="rounded-lg px-2 py-2 text-slate-400 hover:bg-red-50 hover:text-red-700">✕</button>
              </li>)}
            </ul>
            <button type="button" onClick={() => setParticipants((current) => [...current, { key: participantKey++, partner: null }])}
              className="mt-2 rounded-lg px-2 py-1.5 text-sm text-emerald-700 hover:bg-emerald-50">+ Teilnehmer</button>
          </div>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={buttonClass}>{pending ? "Wird gespeichert…" : "Speichern"}</button>
            <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50">Abbrechen</button>
          </div>
        </fieldset>
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
      </form>
    </section>
  );
}

function ProjectTableRow({ project, onEdit, onAddChild, onDeleted }: {
  project: ProjectRow;
  onEdit: () => void;
  onAddChild: () => void;
  onDeleted: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const result = project.income - project.expenses;
  const period = project.startDate || project.endDate
    ? `${project.startDate ? formatDay(project.startDate) : "…"} – ${project.endDate ? formatDay(project.endDate) : "offen"}`
    : null;
  function remove() {
    if (!window.confirm(`„${project.name}“ wirklich löschen?`)) return;
    setError("");
    startTransition(async () => {
      try {
        const response = await deleteProject(project.id);
        if (response.error) setError(response.error);
        else onDeleted();
      } catch {
        setError("Löschen nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }
  const amount = (cents: number) => <span className={cents < 0 ? "text-red-700" : ""}>{money.format(cents / 100)}</span>;
  return (
    <tr className={`border-t border-slate-100 align-top hover:bg-slate-50 ${project.status === "CLOSED" ? "text-slate-500" : ""}`}>
      <th scope="row" className="px-4 py-3 text-left font-normal" style={{ paddingLeft: `${1 + project.depth * 1.5}rem` }}>
        <Link href={`/projects/${project.id}`} className={`block max-w-72 truncate hover:text-emerald-700 hover:underline ${project.hasChildren ? "font-semibold" : "font-medium"}`} title={project.path}>{project.name}</Link>
        <span className="mt-0.5 block text-xs text-slate-500">
          Nr. {project.number}{period && <> · {period}</>}{project.status === "CLOSED" && <> · abgeschlossen</>}
        </span>
        {project.description && <span className="mt-1 block max-w-72 truncate text-xs text-slate-500" title={project.description}>{project.description}</span>}
        {project.participants.length > 0 && <span className="mt-1 block max-w-72 text-xs text-slate-500">
          Teilnehmer:{" "}
          {project.participants.map((partner, index) => <span key={partner.id}>
            {index > 0 && ", "}
            <Link href={`/partners/${partner.id}?project=${project.id}`} className="text-emerald-700 hover:underline" title={`Abrechnung mit ${partner.name} für ${project.name}`}>{partner.name}</Link>
          </span>)}
        </span>}
      </th>
      <td className="px-4 py-3 text-right tabular-nums">{amount(project.income)}</td>
      <td className="px-4 py-3 text-right tabular-nums">{amount(project.expenses)}</td>
      <td className="px-4 py-3 text-right font-semibold tabular-nums">{amount(result)}</td>
      <td className="px-4 py-3 text-right tabular-nums" title="Saldo aller Projektbuchungen: eingelegt (positiv) oder entnommen (negativ)">{amount(project.capital)}</td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap justify-end gap-x-3 gap-y-1 whitespace-nowrap text-sm">
          <Link href={`/projects/${project.id}`} className="font-semibold text-emerald-700 hover:underline" title="Offene Posten je Partner und Abrechnung">Auswertung</Link>
          <Link href={`/income-statement?${reportQuery(project)}`} className="text-emerald-700 hover:underline">Erfolgsrechnung</Link>
          <Link href={`/balance-sheet?${reportQuery(project)}`} className="text-emerald-700 hover:underline">Vermögen</Link>
        </div>
        <div className="mt-1 flex flex-wrap justify-end gap-x-3 gap-y-1 whitespace-nowrap">
          <button onClick={onAddChild} disabled={pending} aria-label={`Unterprojekt zu ${project.name} anlegen`} className="text-sm text-slate-600 hover:underline disabled:opacity-50">+ Unterprojekt</button>
          <button onClick={onEdit} disabled={pending} aria-label={project.name + " bearbeiten"} className="text-sm font-semibold text-emerald-700 hover:underline disabled:opacity-50">Bearbeiten</button>
          {!project.hasBookings && !project.hasChildren && <button onClick={remove} disabled={pending} aria-label={project.name + " löschen"}
            className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">{pending ? "Wird gelöscht…" : "Löschen"}</button>}
        </div>
        {error && <p role="alert" className="mt-2 text-right text-xs text-red-700">{error}</p>}
      </td>
    </tr>
  );
}

export function ProjectManager({ projects, partners }: { projects: ProjectRow[]; partners: PartnerOption[] }) {
  const [editor, setEditor] = useState<{ project: ProjectRow | null; parentId: string | null } | null>(null);
  const [notice, setNotice] = useState("");
  const open = (project: ProjectRow | null, parentId: string | null = null) => {
    setEditor({ project, parentId });
    setNotice("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Projekte</h1>
          <p className="mt-2 max-w-3xl text-slate-600">
            Ordne Buchungszeilen einem Projekt zu, z. B. einer vermieteten Wohnung oder einem Urlaub, unabhängig vom Buchungskonto.
            So bekommst du je Projekt eine eigene Erfolgsrechnung und Vermögensaufstellung. Beträge enthalten alle Unterprojekte.
          </p>
        </div>
        <button onClick={() => open(null)} disabled={editor !== null} className={buttonClass}>Projekt anlegen</button>
      </div>
      {notice && <p role="status" className="mt-5 text-sm text-emerald-700">{notice}</p>}
      {editor !== null && <ProjectForm key={editor.project?.id ?? `new-${editor.parentId ?? ""}`} project={editor.project} parentId={editor.parentId} projects={projects} partners={partners}
        onCancel={() => setEditor(null)} onSaved={() => { setEditor(null); setNotice("Projekt gespeichert."); }} />}
      <div className="mt-8 space-y-4">
        <p className="text-sm text-slate-500">{projects.length} {projects.length === 1 ? "Projekt" : "Projekte"}</p>
        {projects.length === 0 && <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center">
          <h2 className="font-semibold">Noch keine Projekte</h2>
          <p className="mt-2 text-sm text-slate-600">Lege dein erstes Projekt über „Projekt anlegen“ an und wähle es danach im Buchungssatz je Zeile aus.</p>
        </div>}
        {projects.length > 0 && <div role="region" aria-label="Projekttabelle" tabIndex={0} className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm focus-visible:outline-2 focus-visible:outline-emerald-700">
          <table className="w-full min-w-[900px] text-sm">
            <caption className="sr-only">Deine Projekte mit Erträgen, Aufwendungen, Ergebnis und Kapitaleinsatz über die gesamte Laufzeit</caption>
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Projekt</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Erträge</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Aufwendungen</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Ergebnis</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Kapitaleinsatz</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Aktionen</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => <ProjectTableRow key={project.id} project={project}
                onEdit={() => open(project)} onAddChild={() => open(null, project.id)}
                onDeleted={() => { if (editor?.project?.id === project.id) setEditor(null); setNotice("Projekt gelöscht."); }} />)}
            </tbody>
          </table>
        </div>}
      </div>
    </>
  );
}
