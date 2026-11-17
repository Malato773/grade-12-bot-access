import { useState } from "react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { HANDLE_RE } from "@/lib/school-constants";
import { checkGrade12Name, enterExamPortalBot, checkExamDeviceRegistration } from "@/lib/portal.functions";
import { Button } from "@/components/ui/button";
import { ExamDeviceForm } from "./ExamDeviceForm";
import type { ExamDeviceChoice } from "@/lib/exam-device-rules";

export function ExamBotFlow({ supportUrl, initialMode = "portal" }: { supportUrl: string; initialMode?: "portal" | "device" }) {
  const checkName = useServerFn(checkGrade12Name);
  const enter = useServerFn(enterExamPortalBot);
  const checkDevice = useServerFn(checkExamDeviceRegistration);
  const [mode, setMode] = useState<"portal" | "device">(initialMode);
  const [choice, setChoice] = useState<ExamDeviceChoice | null>(null);
  const [step, setStep] = useState<"name" | "handle" | "done">("name");
  const [name, setName] = useState("");
  const [student, setStudent] = useState<{ name: string; section: string } | null>(null);
  const [handle, setHandle] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const help = { action: { label: "Contact us", onClick: () => window.open(supportUrl, "_blank") } };

  async function submitName(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 3) { toast.error("Enter your full name"); return; }
    setBusy(true);
    try {
      const r = await checkName({ data: { name } });
      if (r.ok) { setStudent({ name: r.name, section: r.section }); setStep("handle"); }
      else toast.error("This page is only for Grade 12 students. Type your full name exactly as on the school list.", help);
    } catch { toast.error("Please try again."); } finally { setBusy(false); }
  }

  async function submitHandle(e: React.FormEvent) {
    e.preventDefault();
    if (!HANDLE_RE.test(handle.trim())) { toast.error("Enter a valid Telegram username"); return; }
    setBusy(true);
    try {
      if (mode === "device") {
        const r = await checkDevice({ data: { name: student?.name ?? name, handle } });
        if (!r.ok) { toast.error("Your name and username must be registered in both the student group and exam portal.", help); return; }
        setChoice(r.choice); setStep("done"); return;
      }
      const r = await enter({ data: { name: student?.name ?? name, handle } });
      if (r.ok) { setLink(r.link); setStep("done"); }
      else if (r.reason === "not_in_bot") toast.error("This username hasn't started our school bot yet. Open the school bot, press Start, then try again.", help);
      else if (r.reason === "username_mismatch") toast.error("This username does not match the username saved beside your name in the student list.", help);
      else if (r.reason === "duplicate_username") toast.error("This username is already registered to another student.", help);
      else toast.error("This page is only for Grade 12 students.", help);
    } catch { toast.error("Please try again."); } finally { setBusy(false); }
  }

  return (
    <div className="glass space-y-4 rounded-2xl p-5 sm:p-7">
      <h2 className="text-xl font-bold">Grade 12 exam portal</h2>
      <div className="flex gap-2" role="group" aria-label="Exam portal options">
        <Button variant={mode === "portal" ? "secondary" : "ghost"} aria-pressed={mode === "portal"} onClick={() => { setMode("portal"); setStep("name"); }} disabled={busy}>Exam bot</Button>
        <Button variant={mode === "device" ? "secondary" : "ghost"} aria-pressed={mode === "device"} onClick={() => { setMode("device"); setStep("name"); }} disabled={busy}>Exam device</Button>
      </div>
      {step === "name" && (
        <form onSubmit={submitName} className="space-y-3">
          <p className="text-sm text-muted-foreground">Step 1 of 2 — enter your full name.</p>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Full name" autoFocus />
          <Button className="btn-glow w-full" disabled={busy}>{busy ? "Checking…" : "Continue"}</Button>
        </form>
      )}
      {step === "handle" && student && (
        <form onSubmit={submitHandle} className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Hi <span className="font-semibold text-foreground">{student.name}</span> (12{student.section}). Enter your Telegram username exactly as saved in your student registration and the school bot.
          </p>
          <input className="field" value={handle} onChange={(e) => setHandle(e.target.value)} maxLength={33} placeholder="@telegram username" autoFocus />
          <Button className="btn-glow w-full" disabled={busy}>{busy ? "Checking…" : mode === "device" ? "Check registrations" : "Get the bot link"}</Button>
          <Button type="button" className="btn-ghost w-full text-sm" onClick={() => setStep("name")}>Back</Button>
        </form>
      )}
      {step === "done" && mode === "device" && <ExamDeviceForm name={student?.name ?? name} handle={handle} initial={choice} />}
      {step === "done" && mode === "portal" && (
        <div className="space-y-3 text-center">
          <p className="font-semibold text-success">You're verified, {student?.name}!</p>
          <a href={link} target="_blank" rel="noreferrer" className="btn-glow inline-flex w-full justify-center">Open @BHSSS_EXAM_PORTAL_BOT</a>
        </div>
      )}
    </div>
  );
}
