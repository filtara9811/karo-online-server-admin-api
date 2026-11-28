import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, bool, num, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Btn,
  Chip,
  Chips,
  DeskTable,
  Field,
  Panel,
  Pill,
  TextInput,
  Toggle,
} from "@/components/admin/console-ui";

type JoinOption = { id: string; label: string; hint: string };
type JoinForm = { question: string; options: JoinOption[] };

type FlatRow = {
  id: string;
  name: string;
  slug: string;
  depth: number;
  parentKey: string;
  index: number;
  total: number;
  typeLabel: string;
  items: number;
  on: boolean;
  status: string;
  sortOrder: number;
};

function slugify(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function isVisible(row: Record<string, unknown>) {
  if ("is_active" in row) return bool(row.is_active);
  const status = str(row.status).toLowerCase();
  if (status) return status === "active" || status === "live";
  return true;
}

function sortRows(rows: Record<string, unknown>[]) {
  return [...rows].sort(
    (a, b) => num(a.sort_order) - num(b.sort_order) || str(a.name).localeCompare(str(b.name), "en"),
  );
}

function matchesQuery(row: Record<string, unknown>, q: string) {
  if (!q) return true;
  return [row.name, row.slug, row.group_tag].some((value) => str(value).toLowerCase().includes(q));
}

function parseJoin(value: unknown): JoinForm {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = {};
    }
  }
  const rec = asRecord(raw);
  const options = Array.isArray(rec.options) ? rec.options : [];
  return {
    question: str(rec.question),
    options: options.map((item, index) => {
      const row = asRecord(item);
      return {
        id: str(row.id, `opt-${index + 1}`),
        label: str(row.label),
        hint: str(row.hint),
      };
    }),
  };
}

function newOptionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `opt-${Date.now()}`;
}

function coinField(row: Record<string, unknown>) {
  return (["coins", "coin", "coin_rate_inr"] as const).find((key) => key in row) ?? null;
}

function commissionField(row: Record<string, unknown>) {
  return (["commission_percent", "commission"] as const).find((key) => key in row) ?? null;
}

export default function CatalogPage() {
  const qc = useQueryClient();
  const [view, setView] = useState<"tree" | "coins">("tree");
  const [q, setQ] = useState("");
  const [createKind, setCreateKind] = useState<"category" | "item" | "type">("category");
  const [newName, setNewName] = useState("");
  const [newTypeId, setNewTypeId] = useState("");
  const [newParentId, setNewParentId] = useState("");
  const [itemCategoryId, setItemCategoryId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const catsQ = useQuery({
    queryKey: ["admin-catalog", "categories"],
    queryFn: async () => asList(await apiFetch("/v1/admin/catalog/categories?limit=500")),
  });
  const itemsQ = useQuery({
    queryKey: ["admin-catalog", "items"],
    queryFn: async () => asList(await apiFetch("/v1/admin/catalog/items?limit=500")),
  });
  const typesQ = useQuery({
    queryKey: ["admin-table", "catalog_types"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/catalog_types?limit=500")),
  });

  const categories = catsQ.data ?? [];
  const items = itemsQ.data ?? [];
  const types = typesQ.data ?? [];
  const loadErr = catsQ.error || typesQ.error;

  const itemCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const id = str(item.category_id);
      if (!id) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  const typeLabelOf = (row: Record<string, unknown>) => {
    const type = types.find((entry) => str(entry.id) === str(row.type_id));
    return str(type?.name || type?.code || row.group_tag);
  };

  const flat = useMemo(() => {
    const query = q.trim().toLowerCase();
    const ids = new Set(categories.map((row) => str(row.id)));
    const children = new Map<string, Record<string, unknown>[]>();
    const roots: Record<string, unknown>[] = [];
    for (const row of categories) {
      const parent = str(row.parent_id);
      if (parent && ids.has(parent)) {
        const list = children.get(parent) ?? [];
        list.push(row);
        children.set(parent, list);
      } else {
        roots.push(row);
      }
    }
    const hasTree = children.size > 0;
    const out: FlatRow[] = [];

    const push = (
      row: Record<string, unknown>,
      depth: number,
      parentKey: string,
      index: number,
      total: number,
      typeLabel: string,
    ) => {
      out.push({
        id: str(row.id),
        name: str(row.name, "—"),
        slug: str(row.slug),
        depth,
        parentKey,
        index,
        total,
        typeLabel: typeLabel || "—",
        items: itemCounts.get(str(row.id)) ?? 0,
        on: isVisible(row),
        status: str(row.status),
        sortOrder: num(row.sort_order),
      });
    };

    if (hasTree) {
      const showNode = (row: Record<string, unknown>, force: boolean): boolean => {
        if (force || matchesQuery(row, query)) return true;
        return (children.get(str(row.id)) ?? []).some((child) => showNode(child, false));
      };
      const walk = (nodes: Record<string, unknown>[], depth: number, parentKey: string, force: boolean) => {
        const visible = sortRows(nodes).filter((row) => showNode(row, force));
        visible.forEach((row, index) => {
          push(row, depth, parentKey, index, visible.length, typeLabelOf(row));
          walk(children.get(str(row.id)) ?? [], depth + 1, str(row.id), force || matchesQuery(row, query));
        });
      };
      walk(roots, 0, "root", false);
      return out;
    }

    const groups = new Map<string, { label: string; rows: Record<string, unknown>[] }>();
    for (const row of sortRows(categories)) {
      if (!matchesQuery(row, query)) continue;
      const label = typeLabelOf(row) || "—";
      const key = str(row.type_id) || str(row.group_tag) || "—";
      const group = groups.get(key) ?? { label, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      group.rows.forEach((row, index) => push(row, 0, key, index, group.rows.length, group.label));
    }
    return out;
    // typeLabelOf closes over types, which is the dependency we need.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, itemCounts, q, types]);

  const pending = categories.filter((row) => str(row.status).toLowerCase() === "pending");
  const showStatus = categories.some((row) => str(row.status));

  async function refreshTree() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["admin-catalog", "categories"] }),
      qc.invalidateQueries({ queryKey: ["admin-catalog", "items"] }),
      qc.invalidateQueries({ queryKey: ["admin-table", "catalog_types"] }),
    ]);
  }

  async function patchCategory(body: Record<string, unknown>) {
    await apiFetch("/v1/admin/table/categories", {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  }

  async function addRow() {
    const name = newName.trim();
    if (!name) {
      setErr("Naam likhein.");
      return;
    }
    const slug = slugify(name);
    let table = "categories";
    let typeId: string | null = null;
    let categoryId: string | null = null;
    let parentId: string | null | undefined = null;
    if (createKind === "type") {
      table = "catalog_types";
      parentId = undefined;
    } else if (createKind === "item") {
      if (!itemCategoryId) {
        setErr("Item ke liye category chunein.");
        return;
      }
      table = "catalog_items";
      const category = categories.find((row) => str(row.id) === itemCategoryId);
      typeId = category && str(category.type_id) ? str(category.type_id) : null;
      categoryId = itemCategoryId;
      parentId = undefined;
    } else {
      typeId = newTypeId || null;
      categoryId = null;
      parentId = newParentId || null;
    }
    const body: Record<string, unknown> = {
      name,
      slug,
      is_active: true,
      type_id: typeId,
      category_id: categoryId,
    };
    if (parentId !== undefined) body.parent_id = parentId;
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      await apiFetch(`/v1/admin/table/${table}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setNewName("");
      setNote("Row save ho gayi.");
      await refreshTree();
    } catch (error) {
      setErr(errText(error, "Save fail"));
    } finally {
      setBusy(false);
    }
  }

  async function toggleRow(row: FlatRow) {
    setBusy(true);
    setErr(null);
    try {
      await patchCategory({ id: row.id, is_active: !row.on });
      await qc.invalidateQueries({ queryKey: ["admin-catalog", "categories"] });
    } catch (error) {
      setErr(errText(error, "Visibility save fail"));
    } finally {
      setBusy(false);
    }
  }

  async function move(id: string, dir: -1 | 1) {
    const current = flat.find((row) => row.id === id);
    if (!current) return;
    const siblings = flat.filter((row) => row.parentKey === current.parentKey);
    const index = siblings.findIndex((row) => row.id === id);
    const next = index + dir;
    if (index < 0 || next < 0 || next >= siblings.length) return;
    const a = siblings[index];
    const b = siblings[next];
    let orderA = a.sortOrder;
    let orderB = b.sortOrder;
    if (orderA === orderB) {
      orderA = index;
      orderB = next;
    }
    setBusy(true);
    setErr(null);
    try {
      await patchCategory({ id: a.id, sort_order: orderB });
      await patchCategory({ id: b.id, sort_order: orderA });
      await qc.invalidateQueries({ queryKey: ["admin-catalog", "categories"] });
    } catch (error) {
      setErr(errText(error, "Kram save fail"));
    } finally {
      setBusy(false);
    }
  }

  async function review(id: string, status: "active" | "rejected") {
    if (status === "rejected" && !window.confirm("Is category ko reject karna hai?")) return;
    setBusy(true);
    setErr(null);
    try {
      await patchCategory({ id, status, is_active: status === "active" });
      setNote(status === "active" ? "Category active ho gayi." : "Category reject ho gayi.");
      await qc.invalidateQueries({ queryKey: ["admin-catalog", "categories"] });
    } catch (error) {
      setErr(errText(error, "Review fail"));
    } finally {
      setBusy(false);
    }
  }

  const tableRows = flat.map((row) => ({ ...row }));

  return (
    <>
      <Chips>
        <Chip on={view === "tree"} onClick={() => setView("tree")}>
          Category tree
        </Chip>
        <Chip on={view === "coins"} onClick={() => setView("coins")}>
          Coins & Commission
        </Chip>
      </Chips>
      {view === "coins" ? (
        <CoinsPanel />
      ) : (
        <>
          {loadErr && (
            <div className="mb-3">
              <ErrorBanner
                message={errText(loadErr, "Catalog load fail")}
                onRetry={() => {
                  catsQ.refetch();
                  itemsQ.refetch();
                  typesQ.refetch();
                }}
              />
            </div>
          )}
          {itemsQ.error && (
            <div className="mb-3">
              <ErrorBanner message={errText(itemsQ.error, "Items load fail")} onRetry={() => itemsQ.refetch()} />
            </div>
          )}
          {err && (
            <div className="mb-3">
              <ErrorBanner message={err} />
            </div>
          )}
          {note && <Banner>{note}</Banner>}

          <Panel title="Naya row">
            <Chips>
              <Chip on={createKind === "category"} onClick={() => setCreateKind("category")}>
                Category
              </Chip>
              <Chip on={createKind === "item"} onClick={() => setCreateKind("item")}>
                Item
              </Chip>
              <Chip on={createKind === "type"} onClick={() => setCreateKind("type")}>
                Type
              </Chip>
            </Chips>
            <Field label="Naam">
              <TextInput value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Naya naam" />
            </Field>
            {createKind === "category" && (
              <>
                <Field label="Type">
                  <select className="ko-in" value={newTypeId} onChange={(event) => setNewTypeId(event.target.value)}>
                    <option value="">—</option>
                    {types.map((type) => (
                      <option key={str(type.id)} value={str(type.id)}>
                        {str(type.name || type.code, str(type.id))}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Parent category">
                  <select className="ko-in" value={newParentId} onChange={(event) => setNewParentId(event.target.value)}>
                    <option value="">—</option>
                    {sortRows(categories).map((row) => (
                      <option key={str(row.id)} value={str(row.id)}>
                        {str(row.name, str(row.id))}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            )}
            {createKind === "item" && (
              <Field label="Category">
                <select className="ko-in" value={itemCategoryId} onChange={(event) => setItemCategoryId(event.target.value)}>
                  <option value="">Category chunein</option>
                  {sortRows(categories).map((row) => (
                    <option key={str(row.id)} value={str(row.id)}>
                      {str(row.name, str(row.id))}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Btn tone="orange" disabled={busy || !newName.trim()} onClick={addRow}>
              Jodein
            </Btn>
          </Panel>

          <Panel
            title="Category tree"
            aside={<span>{catsQ.isLoading ? "Load ho raha hai" : `${flat.length} dikh rahe hain`}</span>}
          >
            <Field label="Dhoondhein">
              <TextInput value={q} onChange={(event) => setQ(event.target.value)} placeholder="Naam ya slug" />
            </Field>
            {catsQ.isLoading ? (
              <div className="ko-empty">Category load ho rahi hai</div>
            ) : (
              <DeskTable
                empty="Koi category nahi mili."
                rows={tableRows}
                rowKey={(row) => str(row.id)}
                columns={[
                  {
                    key: "name",
                    label: "Category",
                    render: (row) => (
                      <span style={{ paddingLeft: num(row.depth) * 16 }}>
                        <b>{str(row.name)}</b>
                        {str(row.slug) && <small style={{ display: "block", color: "#7b7a88" }}>{str(row.slug)}</small>}
                      </span>
                    ),
                  },
                  { key: "typeLabel", label: "Type / group" },
                  { key: "items", label: "Items" },
                  ...(showStatus
                    ? [
                        {
                          key: "status",
                          label: "Status",
                          render: (row: Record<string, unknown>) =>
                            str(row.status) ? <Pill tone={str(row.status) === "pending" ? "pd" : str(row.status) === "rejected" ? "rj" : "ok"}>{str(row.status)}</Pill> : "—",
                        },
                      ]
                    : []),
                  {
                    key: "order",
                    label: "Kram",
                    render: (row) => (
                      <span style={{ display: "inline-flex", gap: 6 }}>
                        <Btn disabled={busy || num(row.index) === 0} onClick={() => move(str(row.id), -1)}>
                          Upar
                        </Btn>
                        <Btn disabled={busy || num(row.index) >= num(row.total) - 1} onClick={() => move(str(row.id), 1)}>
                          Neeche
                        </Btn>
                      </span>
                    ),
                  },
                  {
                    key: "on",
                    label: "Dikhe",
                    render: (row) => (
                      <Toggle
                        on={bool(row.on)}
                        label={bool(row.on) ? "Chhupayein" : "Dikhayein"}
                        onClick={() => {
                          const found = flat.find((entry) => entry.id === str(row.id));
                          if (found) void toggleRow(found);
                        }}
                      />
                    ),
                  },
                ]}
              />
            )}
          </Panel>

          <Panel title="Staff upload review" aside={<span>{pending.length}</span>}>
            <DeskTable
              empty="Koi pending category nahi."
              rows={pending}
              rowKey={(row) => str(row.id)}
              columns={[
                { key: "name", label: "Category", render: (row) => str(row.name, "—") },
                { key: "status", label: "Status", render: (row) => <Pill tone="pd">{str(row.status, "pending")}</Pill> },
                {
                  key: "review",
                  label: "Review",
                  render: (row) => (
                    <span style={{ display: "inline-flex", gap: 6 }}>
                      <Btn tone="ok" disabled={busy} onClick={() => review(str(row.id), "active")}>
                        Manzoor
                      </Btn>
                      <Btn tone="no" disabled={busy} onClick={() => review(str(row.id), "rejected")}>
                        Reject
                      </Btn>
                    </span>
                  ),
                },
              ]}
            />
          </Panel>

          <JoinPanel />
        </>
      )}
    </>
  );
}

function JoinPanel() {
  const qc = useQueryClient();
  const [form, setForm] = useState<JoinForm | null>(null);
  const [formLoaded, setFormLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const settingsQ = useQuery({
    queryKey: ["admin-table", "app_settings"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/app_settings?limit=500")),
  });

  useEffect(() => {
    if (!settingsQ.data || formLoaded) return;
    const row = settingsQ.data.find((entry) => str(entry.key) === "join_roles");
    setForm(parseJoin(row?.value));
    setFormLoaded(true);
  }, [settingsQ.data, formLoaded]);

  function update(next: JoinForm) {
    setForm(next);
  }

  async function save() {
    if (!form) return;
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      await apiFetch("/v1/admin/table/app_settings", {
        method: "POST",
        body: JSON.stringify({
          key: "join_roles",
          value: { question: form.question, options: form.options },
        }),
      });
      setNote("Join form save ho gaya.");
      await qc.invalidateQueries({ queryKey: ["admin-table", "app_settings"] });
    } catch (error) {
      setErr(errText(error, "Join form save fail"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Join form ka sawaal">
      {settingsQ.error && (
        <div className="mb-3">
          <ErrorBanner message={errText(settingsQ.error, "Settings load fail")} onRetry={() => settingsQ.refetch()} />
        </div>
      )}
      {err && (
        <div className="mb-3">
          <ErrorBanner message={err} />
        </div>
      )}
      {note && <Banner>{note}</Banner>}
      {settingsQ.isLoading ? (
        <div className="ko-empty">Sawaal load ho raha hai</div>
      ) : !form ? (
        <div className="ko-empty">Join form load nahi hua.</div>
      ) : (
        <>
          <Field label="Sawaal">
            <TextInput
              value={form.question}
              onChange={(event) => update({ ...form, question: event.target.value })}
              placeholder="Aap kaun hain?"
            />
          </Field>
          {form.options.length === 0 && <p className="ko-note">Abhi koi option nahi.</p>}
          {form.options.map((option, index) => (
            <div key={option.id} className="ko-grid-2">
              <Field label="Label">
                <TextInput
                  value={option.label}
                  onChange={(event) => {
                    const options = form.options.slice();
                    options[index] = { ...option, label: event.target.value };
                    update({ ...form, options });
                  }}
                />
              </Field>
              <Field label="Hint">
                <TextInput
                  value={option.hint}
                  onChange={(event) => {
                    const options = form.options.slice();
                    options[index] = { ...option, hint: event.target.value };
                    update({ ...form, options });
                  }}
                />
              </Field>
              <Btn
                tone="no"
                onClick={() => {
                  if (!window.confirm("Yeh option hataana hai?")) return;
                  update({ ...form, options: form.options.filter((entry) => entry.id !== option.id) });
                }}
              >
                Hataayein
              </Btn>
            </div>
          ))}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Btn
              onClick={() =>
                update({
                  ...form,
                  options: [...form.options, { id: newOptionId(), label: "", hint: "" }],
                })
              }
            >
              Option jodein
            </Btn>
            <Btn tone="orange" disabled={busy} onClick={save}>
              Save karein
            </Btn>
          </div>
        </>
      )}
    </Panel>
  );
}

function CoinsPanel() {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { coin: string; commission: string }>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [create, setCreate] = useState({ category: "", coins: "", commission: "" });
  const [creating, setCreating] = useState(false);
  const coinsQ = useQuery({
    queryKey: ["admin-table", "coin_pricing_config"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/coin_pricing_config?limit=500")),
  });
  const rows = coinsQ.data ?? [];

  useEffect(() => {
    const next: Record<string, { coin: string; commission: string }> = {};
    for (const row of coinsQ.data ?? []) {
      const id = str(row.id);
      const coinKey = coinField(row);
      const commissionKey = commissionField(row);
      next[id] = {
        coin: coinKey ? str(row[coinKey]) : "",
        commission: commissionKey ? str(row[commissionKey]) : "",
      };
    }
    setDrafts(next);
  }, [coinsQ.data]);

  async function save(row: Record<string, unknown>) {
    const id = str(row.id);
    const coinKey = coinField(row);
    const commissionKey = commissionField(row);
    if (!id || (!coinKey && !commissionKey)) return;
    const draft = drafts[id] ?? { coin: "", commission: "" };
    const body: Record<string, unknown> = { id };
    if (coinKey) {
      const value = Number(draft.coin);
      if (!Number.isFinite(value)) {
        setErr("Coin ka number likhein.");
        return;
      }
      body[coinKey] = value;
    }
    if (commissionKey) {
      const value = Number(draft.commission);
      if (!Number.isFinite(value)) {
        setErr("Commission ka number likhein.");
        return;
      }
      body[commissionKey] = value;
    }
    setBusyId(id);
    setErr(null);
    setNote(null);
    try {
      await apiFetch("/v1/admin/table/coin_pricing_config", {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setNote("Pricing save ho gayi.");
      await qc.invalidateQueries({ queryKey: ["admin-table", "coin_pricing_config"] });
    } catch (error) {
      setErr(errText(error, "Pricing save fail"));
    } finally {
      setBusyId(null);
    }
  }

  async function createRow() {
    const coins = Number(create.coins);
    const commission = Number(create.commission);
    if (!create.category.trim() || !Number.isFinite(coins) || !Number.isFinite(commission)) {
      setErr("Category, coins aur commission likhein.");
      return;
    }
    setCreating(true);
    setErr(null);
    setNote(null);
    try {
      await apiFetch("/v1/admin/table/coin_pricing_config", {
        method: "POST",
        body: JSON.stringify({
          category: create.category.trim(),
          coins,
          commission_percent: commission,
        }),
      });
      setCreate({ category: "", coins: "", commission: "" });
      setNote("Pricing row save ho gayi.");
      await qc.invalidateQueries({ queryKey: ["admin-table", "coin_pricing_config"] });
    } catch (error) {
      setErr(errText(error, "Pricing save fail"));
    } finally {
      setCreating(false);
    }
  }

  const showCoin = rows.some((row) => coinField(row));
  const showCommission = rows.some((row) => commissionField(row));

  return (
    <Panel title="Coins & Commission">
      {coinsQ.error && (
        <div className="mb-3">
          <ErrorBanner message={errText(coinsQ.error, "Pricing load fail")} onRetry={() => coinsQ.refetch()} />
        </div>
      )}
      {err && (
        <div className="mb-3">
          <ErrorBanner message={err} />
        </div>
      )}
      {note && <Banner>{note}</Banner>}
      {coinsQ.isLoading ? (
        <div className="ko-empty">Pricing load ho rahi hai</div>
      ) : rows.length === 0 ? (
        <>
          <div className="ko-empty">Koi coin pricing row nahi hai.</div>
          <div style={{ marginTop: 12 }}>
            <Field label="Category">
              <TextInput value={create.category} onChange={(event) => setCreate({ ...create, category: event.target.value })} />
            </Field>
            <Field label="Coins">
              <TextInput type="number" value={create.coins} onChange={(event) => setCreate({ ...create, coins: event.target.value })} />
            </Field>
            <Field label="Commission %">
              <TextInput
                type="number"
                step="0.1"
                value={create.commission}
                onChange={(event) => setCreate({ ...create, commission: event.target.value })}
              />
            </Field>
            <Btn tone="orange" disabled={creating} onClick={createRow}>
              Save karein
            </Btn>
          </div>
        </>
      ) : (
        <DeskTable
          empty="Koi coin pricing row nahi hai."
          rows={rows}
          rowKey={(row) => str(row.id)}
          columns={[
            {
              key: "category",
              label: "Category",
              render: (row) => str(row.category || row.name || row.id, "—"),
            },
            ...(showCoin
              ? [
                  {
                    key: "coin",
                    label: "Coin",
                    render: (row: Record<string, unknown>) => {
                      const key = coinField(row);
                      if (!key) return "—";
                      const id = str(row.id);
                      return (
                        <TextInput
                          type="number"
                          step="0.01"
                          aria-label={key}
                          value={drafts[id]?.coin ?? ""}
                          onChange={(event) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [id]: { coin: event.target.value, commission: prev[id]?.commission ?? "" },
                            }))
                          }
                        />
                      );
                    },
                  },
                ]
              : []),
            ...(showCommission
              ? [
                  {
                    key: "commission",
                    label: "Commission",
                    render: (row: Record<string, unknown>) => {
                      const key = commissionField(row);
                      if (!key) return "—";
                      const id = str(row.id);
                      return (
                        <TextInput
                          type="number"
                          step="0.1"
                          aria-label={key}
                          value={drafts[id]?.commission ?? ""}
                          onChange={(event) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [id]: { coin: prev[id]?.coin ?? "", commission: event.target.value },
                            }))
                          }
                        />
                      );
                    },
                  },
                ]
              : []),
            {
              key: "save",
              label: "",
              render: (row) => (
                <Btn tone="orange" disabled={busyId === str(row.id) || (!coinField(row) && !commissionField(row))} onClick={() => save(row)}>
                  Save karein
                </Btn>
              ),
            },
          ]}
        />
      )}
    </Panel>
  );
}
