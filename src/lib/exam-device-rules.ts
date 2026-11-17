import { normalizeName } from "./school-constants";
import { matchesStudentRegistration, sameExamHandle, type ExamBotEntry } from "./exam-bot-rules";

export const EXAM_DEVICES = ["Phone", "PC", "Tablet", "Other"] as const;
export type ExamDeviceChoice = { device: typeof EXAM_DEVICES[number]; other: string; confirmed_at: string };
export const EXAM_DEVICE_PREFIX = "exam_device:";
export function canConfirmExamDevice(name: string, handle: string, grade: string, joins: { full_name: string; telegram_handle: string }[], entries: ExamBotEntry[]) {
  return grade === "12" && matchesStudentRegistration(name, handle, joins) && entries.some((e) => normalizeName(e.full_name) === normalizeName(name) && sameExamHandle(e.telegram_handle, handle));
}