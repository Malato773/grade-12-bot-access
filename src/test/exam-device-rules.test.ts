import { expect, it } from "vitest";
import { canConfirmExamDevice, EXAM_DEVICES } from "@/lib/exam-device-rules";
const join = { full_name: "Student One", telegram_handle: "@student_one" };
const entry = { ...join, section: "A", entered_at: "2026-11-17T00:00:00Z" };
it("allows Grade 12 students registered in both places", () => {
  expect(canConfirmExamDevice(join.full_name, join.telegram_handle, "12", [join], [entry])).toBe(true);
});
it("denies students missing group registration", () => {
  expect(canConfirmExamDevice(join.full_name, join.telegram_handle, "12", [], [entry])).toBe(false);
});
it("denies students missing exam portal registration", () => {
  expect(canConfirmExamDevice(join.full_name, join.telegram_handle, "12", [join], [])).toBe(false);
});
it("denies grades other than 12", () => {
  expect(canConfirmExamDevice(join.full_name, join.telegram_handle, "11", [join], [entry])).toBe(false);
});
it("denies another student's username", () => {
  expect(canConfirmExamDevice(join.full_name, "@student_two", "12", [join], [entry])).toBe(false);
});
it("offers phone, PC, tablet and another device", () => {
  expect([...EXAM_DEVICES]).toEqual(["Phone", "PC", "Tablet", "Other"]);
});