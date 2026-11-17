import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Smartphone, Monitor, Tablet, Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmExamDevice } from "@/lib/portal.functions";
import { EXAM_DEVICES, type ExamDeviceChoice } from "@/lib/exam-device-rules";

export function ExamDeviceForm({ name, handle, initial }: { name: string; handle: string; initial: ExamDeviceChoice | null }) {
  const save = useServerFn(confirmExamDevice);
  const [device, setDevice] = useState<ExamDeviceChoice["device"] | "">(initial?.device ?? "");
  const [other, setOther] = useState(initial?.other ?? "");
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const icons = [Smartphone, Monitor, Tablet, Package];
  return <form className="space-y-4" onSubmit={async (e) => {
    e.preventDefault(); if (!device) return;
    setBusy(true);
    try {
      const r = await save({ data: { name, handle, device, other } });
      if (!r.ok) { toast.error("Your name and username must be registered in both the student group and exam portal."); return; }
      setSaved(r.choice); toast.success("Exam device confirmed");
    } catch { toast.error("Could not save. Please try again."); } finally { setBusy(false); }
  }}>
    <p className="font-semibold">{name}</p>
    <fieldset className="space-y-3"><legend className="mb-3 text-sm text-muted-foreground">What will you bring for the exam?</legend>
      <div className="grid grid-cols-2 gap-3">{EXAM_DEVICES.map((d, i) => { const Icon = icons[i] ?? Package; return <label key={d} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-4 ${device === d ? "border-primary bg-primary/10" : "border-border"}`}><input type="radio" name="exam-device" value={d} checked={device === d} onChange={() => setDevice(d)} required /><Icon className="size-5 shrink-0" /><span>{d}</span></label>; })}</div>
    </fieldset>
    {device === "Other" && <input className="field" aria-label="Other exam device" placeholder="Device name" minLength={2} maxLength={120} required value={other} onChange={(e) => setOther(e.target.value)} />}
    <Button type="submit" className="btn-glow w-full" disabled={busy || !device}>{busy ? "Saving…" : saved ? "Update confirmation" : "Confirm device"}</Button>
    {saved && <p role="status" className="text-sm text-success">Confirmed: {saved.device === "Other" ? saved.other : saved.device}</p>}
  </form>;
}