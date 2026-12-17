import type { KpPricing, Role } from "../types";
import { KP_PRICING_DEFAULT } from "../types";
import type { State } from "../store";

interface Props {
  view: "settings" | "preview";
  state: State;
  role: Role;
  onSettings: (patch: { kpPricing?: KpPricing }) => void;
}

function Section({
  title,
  children
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="cf-card-app p-cf-3">
      <h2 className="mb-cf-2 text-[12px] font-medium uppercase tracking-[0.08em] text-cf-muted-2">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Summary({ kp }: { kp: KpPricing }) {
  const tiers = [...kp.discountTiers].sort((a, b) => a.minItems - b.minItems);
  return (
    <div className="cf-card-app p-cf-3">
      <h2 className="text-[13px] font-medium text-cf-text">Сводка</h2>
      <dl className="mt-cf-2 space-y-cf-2 text-[12px]">
        <div className="flex justify-between gap-cf-2">
          <dt className="text-cf-muted">Минимальная маржа</dt>
          <dd className="text-right text-cf-text">{Math.round(kp.minMargin * 100)}%</dd>
        </div>
        <div className="flex justify-between gap-cf-2">
          <dt className="text-cf-muted">Режим цены</dt>
          <dd className="text-right text-cf-text">
            {kp.pricingMode === "smart" ? "Гибкий движок КП" : "Legacy (таблица Android)"}
          </dd>
        </div>
        <div className="flex justify-between gap-cf-2">
          <dt className="text-cf-muted">Порогов скидки</dt>
          <dd className="text-right text-cf-text">{tiers.length}</dd>
        </div>
      </dl>
      {tiers.length > 0 && (
        <div className="mt-cf-3 border-t border-cf-border-soft pt-cf-2">
          <p className="text-[11px] font-medium text-cf-muted">Скидки за комплекс</p>
          <ul className="mt-cf-1 space-y-1 text-[12px] text-cf-text">
            {tiers.map((tier) => (
              <li key={tier.minItems} className="flex justify-between gap-cf-2">
                <span>от {tier.minItems} поз.</span>
                <span>{Math.round(tier.discount * 1000) / 10}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-cf-3 border-t border-cf-border-soft pt-cf-2 text-[11px] leading-relaxed text-cf-muted">
        Итоговая цена не опускается ниже минимальной маржи. Изменения сохраняются автоматически.
      </p>
    </div>
  );
}

/** Раздел КП: настройки ценообразования и сводка. */
export function KpScreen({ view, state, role, onSettings }: Props) {
  const kp = state.kpPricing ?? KP_PRICING_DEFAULT;
  const canManageKp = role === "dispatcher" || role === "planner";

  if (!canManageKp) {
    return <p className="cf-empty">Раздел доступен в режиме планера или диспетчера.</p>;
  }

  if (view === "preview") {
    return (
      <div className="mx-auto w-full max-w-3xl p-cf-4 pb-cf-6">
        <Summary kp={kp} />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl p-cf-4 pb-cf-6">
      <div className="grid gap-cf-4 lg:grid-cols-[1fr_280px]">
        <div className="space-y-cf-3">
          <Section title="Основное">
            <label className="block" htmlFor="kp-min-margin">
              <span className="mb-cf-1 block text-[11px] font-medium text-cf-muted">
                Минимальная маржа, %
              </span>
              <input
                id="kp-min-margin"
                className="cf-field"
                type="number"
                min={0}
                max={95}
                step={1}
                value={Math.round(kp.minMargin * 100)}
                onChange={(event) => {
                  const pct = Number(event.target.value);
                  const minMargin = Math.min(
                    Math.max(Number.isFinite(pct) ? pct / 100 : kp.minMargin, 0),
                    0.95
                  );
                  onSettings({ kpPricing: { ...kp, minMargin } });
                }}
              />
            </label>

            <label className="mt-cf-2 block" htmlFor="kp-pricing-mode">
              <span className="mb-cf-1 block text-[11px] font-medium text-cf-muted">
                Режим формирования цены
              </span>
              <select
                id="kp-pricing-mode"
                className="cf-field"
                value={kp.pricingMode}
                onChange={(event) =>
                  onSettings({
                    kpPricing: {
                      ...kp,
                      pricingMode: event.target.value === "legacy" ? "legacy" : "smart"
                    }
                  })
                }
              >
                <option value="smart">Гибкий движок КП</option>
                <option value="legacy">Legacy (таблица Android)</option>
              </select>
            </label>
          </Section>

          <Section title="Параметры">
            <div className="flex items-center justify-between gap-cf-2">
              <p className="text-[12px] font-medium text-cf-text">Конструктор скидок за комплекс</p>
              <button
                type="button"
                className="cf-btn cf-btn--ghost"
                onClick={() => {
                  const maxMin = kp.discountTiers.reduce((a, t) => Math.max(a, t.minItems), 0);
                  const maxDisc = kp.discountTiers.reduce((a, t) => Math.max(a, t.discount), 0);
                  onSettings({
                    kpPricing: {
                      ...kp,
                      discountTiers: [
                        ...kp.discountTiers,
                        { minItems: maxMin + 1, discount: maxDisc }
                      ].sort((a, b) => a.minItems - b.minItems)
                    }
                  });
                }}
              >
                + Добавить порог
              </button>
            </div>

            <div className="mt-cf-2 space-y-cf-2">
              {kp.discountTiers.map((tier, index) => (
                <div key={index} className="flex items-center gap-cf-2">
                  <input
                    className="cf-field"
                    type="number"
                    min={1}
                    step={1}
                    aria-label="От скольких позиций"
                    value={tier.minItems}
                    onChange={(event) => {
                      const tiers = kp.discountTiers
                        .map((t, i) =>
                          i === index
                            ? { ...t, minItems: Math.max(1, Math.floor(Number(event.target.value) || 1)) }
                            : t
                        )
                        .sort((a, b) => a.minItems - b.minItems);
                      onSettings({ kpPricing: { ...kp, discountTiers: tiers } });
                    }}
                  />
                  <input
                    className="cf-field"
                    type="number"
                    min={0}
                    max={95}
                    step={0.5}
                    aria-label="Скидка, %"
                    value={Math.round(tier.discount * 1000) / 10}
                    onChange={(event) => {
                      const tiers = kp.discountTiers.map((t, i) =>
                        i === index
                          ? {
                              ...t,
                              discount: Math.min(
                                Math.max((Number(event.target.value) || 0) / 100, 0),
                                0.95
                              )
                            }
                          : t
                      );
                      onSettings({ kpPricing: { ...kp, discountTiers: tiers } });
                    }}
                  />
                  <button
                    type="button"
                    className="cf-btn cf-btn--ghost shrink-0"
                    onClick={() =>
                      onSettings({
                        kpPricing: {
                          ...kp,
                          discountTiers: kp.discountTiers.filter((_, i) => i !== index)
                        }
                      })
                    }
                  >
                    Удалить
                  </button>
                </div>
              ))}
            </div>

            <div className="mt-cf-3 flex flex-wrap gap-cf-2 border-t border-cf-border-soft pt-cf-3">
              <button
                type="button"
                className="cf-btn cf-btn--ghost"
                onClick={() =>
                  onSettings({
                    kpPricing: {
                      ...KP_PRICING_DEFAULT,
                      discountTiers: KP_PRICING_DEFAULT.discountTiers.map((x) => ({ ...x }))
                    }
                  })
                }
              >
                Сбросить
              </button>
            </div>
          </Section>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-cf-4 lg:self-start">
          <Summary kp={kp} />
        </aside>
      </div>
    </div>
  );
}
