import { useState, type FormEvent } from "react";
import type { IntakeQuestion } from "../api/types.js";

export interface BookingFormValues {
  name: string;
  email: string;
  notes: string;
  answers: { questionId: string; answer: string }[];
}

export interface BookingFormProps {
  onSubmit: (values: BookingFormValues) => void;
  submitting: boolean;
  questions?: IntakeQuestion[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function BookingForm({ onSubmit, submitting, questions = [] }: BookingFormProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  function setAnswer(questionId: string, value: string) {
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError("Please enter your name."); return; }
    if (!EMAIL.test(email)) { setError("Please enter a valid email address."); return; }
    for (const q of questions) {
      if (q.required && !(answers[q.id] ?? "").trim()) { setError(`Please answer: ${q.label}`); return; }
    }
    setError(null);
    const answerList = questions
      .map((q) => ({ questionId: q.id, answer: (answers[q.id] ?? "").trim() }))
      .filter((a) => a.answer);
    onSubmit({ name: name.trim(), email: email.trim(), notes: notes.trim(), answers: answerList });
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="field">
        <label htmlFor="name">Name</label>
        <input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="notes">Notes</label>
        <textarea id="notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {questions.map((q) => (
        <div className="field" key={q.id}>
          <label htmlFor={`question-${q.id}`}>{q.required ? `${q.label} *` : q.label}</label>
          {q.type === "textarea" ? (
            <textarea id={`question-${q.id}`} rows={3} value={answers[q.id] ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)} />
          ) : q.type === "select" ? (
            <select id={`question-${q.id}`} value={answers[q.id] ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)}>
              <option value="">Select…</option>
              {(q.options ?? []).map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          ) : (
            <input id={`question-${q.id}`} value={answers[q.id] ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)} />
          )}
        </div>
      ))}
      {error && <p className="error">{error}</p>}
      <button type="submit" className="btn-primary" disabled={submitting} style={{ width: "100%", marginTop: "var(--s-2)" }}>
        Confirm Booking
      </button>
    </form>
  );
}
