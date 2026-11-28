import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Banner, Btn, ColumnBoard, Kpi, KpiGrid } from "@/components/admin/console-ui";

type Bucket = "naye" | "print" | "sent";

type Card = {
  id: string;
  table: "qr_assets" | "qr_batches";
  title: string;
  meta: string;
  bucket: Bucket;
};

const PRINTING = new Set(["printing", "print"]);
const SENT = new Set(["shipped", "delivered", "sent"]);

function bucketOf(status: string): Bucket {
  const s = status.trim().toLowerCase();
  if (PRINTING.has(s)) return "print";
  if (SENT.has(s)) return "sent";
  return "naye";
}

function pick(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    if (key in row && row[key] != null && str(row[key]).trim()) return str(row[key]).trim();
  }
  return "";
}

function toCard(row: Record<string, unknown>, table: Card["table"]): Card | null {
  const id = str(row.id);
  if (!id) return null;
  const title = pick(row, ["business_name", "shop_name", "name", "batch_code", "title", "code"]) || "Bina naam";
  const product = [pick(row, ["product", "product_name", "size", "size_preset"]), pick(row, ["quantity"])]
    .filter(Boolean)
    .join(" · ");
  const place = pick(row, ["area", "awb", "awb_number", "tracking_number", "tracking", "city", "zone"]);
  const kind = table === "qr_batches" ? "Batch" : "Sticker";
  const meta = [kind, product, place].filter(Boolean).join(" · ");
  return { id, table, title, meta: meta || kind, bucket: bucketOf(str(row.status)) };
}

export default function QrAssetsPage() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const assetsQ = useQuery({
    queryKey: ["admin-table", "qr_assets"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_assets")),
  });
  const batchesQ = useQuery({
    queryKey: ["admin-table", "qr_batches"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_batches")),
  });

  const cards = useMemo(() => {
    const rows = [
      ...(assetsQ.data ?? []).map((row) => toCard(row, "qr_assets")),
      ...(batchesQ.data ?? []).map((row) => toCard(row, "qr_batches")),
    ].filter((row): row is Card => row != null);
    const seen = new Set<string>();
    return rows.filter((row) => {
      const key = `${row.table}:${row.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [assetsQ.data, batchesQ.data]);

  const columns = (["naye", "print", "sent"] as const).map((bucket) => ({
    title: bucket === "naye" ? "Naye" : bucket === "print" ? "Chhap rahe" : "Bhej diye",
    items: cards
      .filter((card) => card.bucket === bucket)
      .map((card) => ({
        id: `${card.table}:${card.id}`,
        title: card.title,
        meta: card.meta,
        action:
          bucket === "sent" ? undefined : (
            <Btn disabled={busy === card.id} onClick={() => move(card, bucket === "naye" ? "printing" : "shipped")}>
              {busy === card.id ? "Save ho raha hai…" : bucket === "naye" ? "Chhapna shuru" : "Bhej diya"}
            </Btn>
          ),
      })),
  }));

  async function move(card: Card, status: "printing" | "shipped") {
    setBusy(card.id);
    setNote(null);
    try {
      await apiFetch(`/v1/admin/table/${card.table}`, {
        method: "PATCH",
        body: JSON.stringify({ id: card.id, status }),
      });
      setNote({ tone: "ok", text: status === "printing" ? "Chhapna shuru ho gaya" : "Bhej diya mark ho gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-table", card.table] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Status save nahi hua" });
    } finally {
      setBusy("");
    }
  }

  const err = assetsQ.error || batchesQ.error;
  const loading = assetsQ.isLoading || batchesQ.isLoading;

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {err && (
        <ErrorBanner
          message={err instanceof Error ? err.message : "QR list load nahi hui"}
          onRetry={() => {
            void assetsQ.refetch();
            void batchesQ.refetch();
          }}
        />
      )}
      {note && <Banner tone={note.tone}>{note.text}</Banner>}
      <KpiGrid>
        <Kpi highlight label="Naye" value={cards.filter((card) => card.bucket === "naye").length} hint="print ki line me nahi" />
        <Kpi label="Chhap rahe" value={cards.filter((card) => card.bucket === "print").length} />
        <Kpi label="Bhej diye" value={cards.filter((card) => card.bucket === "sent").length} />
      </KpiGrid>
      {loading && !cards.length ? (
        <Banner>Load ho raha hai…</Banner>
      ) : (
        <ColumnBoard columns={columns} />
      )}
    </div>
  );
}
