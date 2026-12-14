import { useEffect, useState } from "react";
import { planPricePesewas, validityRange } from "../payments/pricing";
import { listPurchases } from "../payments/history";
import type { PlanSelection } from "../payments/types";
import { Icon } from "../icons";

function ContactlessIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M6.5 7.5a7 7 0 0 1 0 9" />
      <path d="M10.5 4.5a12 12 0 0 1 0 15" />
      <path d="M14.5 1.5a17 17 0 0 1 0 21" />
    </svg>
  );
}

export interface PayPanelProps {
  status: string;
  detail?: string;
  email?: string;
  reference?: string;
  message?: string;
  busy?: boolean;
  onPay?: (plan: PlanSelection, email: string) => void;
  onRestore?: (email: string, reference: string) => void;
  onRemember?: (email: string, reference: string) => void;
  onBack?: () => void;
}

function statusTone(status: string): string {
  if (status === "Plan Active") return "active";
  if (status === "Expired") return "expired";
  return "trialing";
}

export function PayPanel({
  status, detail = "", email: savedEmail = "", reference: savedReference = "",
  message = "", busy = false, onPay, onRestore, onRemember, onBack,
}: PayPanelProps) {
  const [email, setEmail] = useState(savedEmail);
  const [reference, setReference] = useState(savedReference);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" ? true : navigator.onLine);
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (savedEmail) setEmail(savedEmail);
  }, [savedEmail]);

  useEffect(() => {
    if (savedReference) setReference(savedReference);
  }, [savedReference]);

  const updateEmail = (value: string) => {
    setEmail(value);
    onRemember?.(value, reference);
  };

  const updateReference = (value: string) => {
    setReference(value);
    onRemember?.(email, value);
  };

  const pay = (kind: "six-months" | "annual", months: number) => {
    onPay?.({ kind, months, amountPesewas: planPricePesewas(kind, months) }, email);
  };

  return (
    <section className="pay-panel" aria-label="Subscription">
      <div className="pay-topbar">
        <button className="pay-breadcrumb" onClick={onBack}>← Back to library</button>
        <button className="pay-history-btn" aria-label="Purchase history" title="Purchase history"
          onClick={() => setHistoryOpen(value => !value)}><Icon name="history" size={16} /></button>
      </div>
      {historyOpen && (
        <section className="pay-history" aria-label="Purchase history">
          <h2>Purchase history</h2>
          {listPurchases().length ? (
            <ul>
              {listPurchases().map(item => (
                <li key={item.reference}>
                  <strong>{item.reference}</strong>
                  <span>{item.kind === "restore" ? "Restored" : item.amountPesewas == null ? "Payment" : `₵${(item.amountPesewas / 100).toFixed(2)}`}</span>
                  <small>{new Date(item.at).toLocaleDateString()}{item.months ? ` · ${item.months} months` : ""}</small>
                </li>
              ))}
            </ul>
          ) : <p>No purchases saved on this device yet.</p>}
        </section>
      )}
      {!online && <p className="pay-offline" role="status">You're offline. Connect to pay or restore.</p>}
      <div className="pay-panel-head">
        <span className="library-eyebrow">SUBSCRIPTION STATUS</span>
        <h1 className={`pay-status ${statusTone(status)}`}>{status}</h1>
        {detail && <p className="pay-status-detail" role="status">{detail}</p>}
      </div>
      <div className="pay-layout">
        <div className="pay-paper">
          <div className="pay-card">
            <label className="pay-field gold-field">Email
              <input type="email" value={email} onChange={event => updateEmail(event.target.value)} placeholder="you@example.com" />
            </label>
            <div className="pay-card-options">
              <div className="pay-card-option silver">
                <span className="pay-card-top"><span className="pay-card-tier">SILVER</span><span className="pay-card-brand">studyGuide</span></span>
                <span className="pay-card-chip" aria-hidden="true" />
                <span className="pay-card-waves" aria-hidden="true"><ContactlessIcon /></span>
                <span className="pay-card-valid">
                  <small>VALID THRU</small>
                  <span className="pay-card-number">{validityRange(6)}</span>
                </span>
                <span className="pay-card-foot">
                  <span>6 months for ₵30</span>
                  <button className="pay-now" disabled={!online || busy || !email} onClick={() => pay("six-months", 6)}>Pay Now</button>
                </span>
                <span className="pay-card-globe" aria-hidden="true" />
              </div>
              <div className="pay-card-option gold">
                <span className="pay-card-top"><span className="pay-card-tier">GOLD</span><span className="pay-card-brand">studyGuide</span></span>
                <span className="pay-card-chip" aria-hidden="true" />
                <span className="pay-card-waves" aria-hidden="true"><ContactlessIcon /></span>
                <span className="pay-card-valid">
                  <small>VALID THRU</small>
                  <span className="pay-card-number">{validityRange(12)}</span>
                </span>
                <span className="pay-card-foot">
                  <span>1 year for ₵50</span>
                  <button className="pay-now" disabled={!online || busy || !email} onClick={() => pay("annual", 12)}>Pay Now</button>
                </span>
                <span className="pay-card-globe" aria-hidden="true" />
              </div>
            </div>
            <div className="pay-reference-entry">
              <p>Already have a subscription? Enter the reference number below to continue using.</p>
              <label className="pay-field gold-field">Reference
                <input value={reference} onChange={event => updateReference(event.target.value)} placeholder="SG-..." />
              </label>
              <div className="pay-row">
                <button className="pay-secondary" disabled={!online || busy || !email || !reference}
                  onClick={() => onRestore?.(email, reference)}>Continue with reference</button>
                <span className="pay-message" role="status">{message}</span>
              </div>
            </div>
            {savedReference && <p className="pay-reference">Payment reference <strong>{savedReference}</strong></p>}
          </div>
        </div>
        <aside className="pay-brief" aria-label="Subscription guide">
          <div className="pay-brief-head">
            <h2>Choose your access</h2>
          </div>
          <div className="pay-brief-plans">
            <div className="pay-brief-plan">
              <span className="pay-brief-tier">Silver</span>
              <span className="pay-brief-price">₵30</span>
              <span className="pay-brief-detail">6 months · ₵5 / month</span>
            </div>
            <div className="pay-brief-plan">
              <span className="pay-brief-tier">Gold</span>
              <span className="pay-brief-price">₵50</span>
              <span className="pay-brief-detail">12 months · ₵4.17 / month · saves ₵10</span>
            </div>
          </div>
          <div className="pay-brief-steps">
            <h3>How to subscribe</h3>
            <ol>
              <li><span>Enter your email</span><small>Use the address tied to your access.</small></li>
              <li><span>Pick a card and pay</span><small>Card or mobile money, in the secure window.</small></li>
              <li><span>Keep your reference</span><small>It appears below the cards after payment.</small></li>
              <li><span>Use on phone and PC</span><small>Enter the same email and reference on each device to download your license.</small></li>
            </ol>
          </div>
          <p className="pay-brief-foot">{detail || "Check back when payments are available."}</p>
        </aside>
      </div>
    </section>
  );
}
