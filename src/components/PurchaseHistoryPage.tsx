import { Icon } from "../icons";
import { listPurchases } from "../payments/history";

export function PurchaseHistoryPage({ onBack }: { onBack: () => void }) {
  const purchases = listPurchases();
  return (
    <section className="purchase-history-page" aria-label="Purchase history">
      <button className="pay-breadcrumb" onClick={onBack}>← Back to subscription</button>
      <div className="purchase-history-head">
        <span className="library-eyebrow">PURCHASE HISTORY</span>
        <h1>Your purchases</h1>
        <p>Payments and restored licences saved on this device.</p>
      </div>
      {purchases.length ? (
        <ul className="purchase-history-list">
          {purchases.map(item => (
            <li key={item.reference}>
              <span className="purchase-history-icon"><Icon name={item.kind === "restore" ? "history" : "subscription"} size={18} /></span>
              <span className="purchase-history-main">
                <strong>{item.reference}</strong>
                <small>{item.email || "No email saved"}</small>
              </span>
              <span className="purchase-history-meta">
                <strong>{item.kind === "restore" ? "Restored" : item.amountPesewas == null ? "Payment" : `₵${(item.amountPesewas / 100).toFixed(2)}`}</strong>
                <small>{new Date(item.at).toLocaleDateString()}{item.months ? ` · ${item.months} months` : ""}</small>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="purchase-history-empty">No purchases saved on this device yet.</p>
      )}
    </section>
  );
}
