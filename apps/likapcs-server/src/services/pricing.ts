/**
 * Pricing rules and prepaid packages (Phase 3). Rules decide the hourly terms for a station at a
 * given instant (business time zone); packages are fixed-price blocks of minutes.
 */
import {
  localClock,
  selectPricingRule,
  termsOf,
  type GamingPackageInput,
  type GamingPackageSummary,
  type PricingRuleInput,
  type PricingRuleLike,
  type PricingRuleSummary,
  type PricingTerms,
  type UpdateGamingPackageInput,
  type UpdatePricingRuleInput,
} from '@likapcs/shared';
import type { DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { badRequest, notFound } from '../errors.js';
import { recordAudit, type AuditActor } from './audit.js';
import type { SettingsService } from './settings.js';

interface RuleRow {
  id: string;
  name: string;
  station_id: string | null;
  station_code: string | null;
  group_id: string | null;
  group_name: string | null;
  rate_mode: 'flat' | 'ladder';
  tiers: { up_to_minutes: number; price_cents: number }[] | null;
  days_of_week: number[];
  start_time: string | null;
  end_time: string | null;
  rate_cents_per_hour: string | number;
  billing_increment_minutes: number;
  minimum_charge_cents: string | number;
  minimum_minutes: number;
  free_minutes: number;
  rounding_mode: 'up' | 'down' | 'nearest';
  rounding_increment_cents: string | number;
  is_happy_hour: boolean;
  priority: number;
  is_active: boolean;
  valid_from: string | null;
  valid_to: string | null;
  created_at: Date;
  updated_at: Date;
}

interface PackageRow {
  id: string;
  name: string;
  duration_minutes: number;
  price_cents: string | number;
  station_ids: string[] | null;
  group_id: string | null;
  group_name: string | null;
  days_of_week: number[];
  start_time: string | null;
  end_time: string | null;
  is_promotional: boolean;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

const RULE_SELECT = `
  SELECT r.id, r.name, r.station_id, s.code AS station_code, r.group_id, g.name AS group_name,
         r.rate_mode,
         (SELECT COALESCE(json_agg(json_build_object('up_to_minutes', t.up_to_minutes, 'price_cents', t.price_cents)
                                   ORDER BY t.up_to_minutes), '[]'::json)
            FROM pricing_tiers t WHERE t.rule_id = r.id) AS tiers,
         r.days_of_week,
         to_char(r.start_time, 'HH24:MI') AS start_time, to_char(r.end_time, 'HH24:MI') AS end_time,
         r.rate_cents_per_hour, r.billing_increment_minutes, r.minimum_charge_cents, r.minimum_minutes,
         r.free_minutes, r.rounding_mode, r.rounding_increment_cents, r.is_happy_hour, r.priority, r.is_active,
         to_char(r.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(r.valid_to, 'YYYY-MM-DD') AS valid_to,
         r.created_at, r.updated_at
    FROM pricing_rules r
    LEFT JOIN stations s ON s.id = r.station_id
    LEFT JOIN station_groups g ON g.id = r.group_id`;

const PACKAGE_SELECT = `
  SELECT p.id, p.name, p.duration_minutes, p.price_cents, p.station_ids, p.group_id, g.name AS group_name, p.days_of_week,
         to_char(p.start_time, 'HH24:MI') AS start_time, to_char(p.end_time, 'HH24:MI') AS end_time,
         p.is_promotional, to_char(p.valid_from, 'YYYY-MM-DD') AS valid_from,
         to_char(p.valid_to, 'YYYY-MM-DD') AS valid_to, p.is_active, p.sort_order, p.created_at, p.updated_at
    FROM gaming_packages p
    LEFT JOIN station_groups g ON g.id = p.group_id`;

function mapRule(row: RuleRow): PricingRuleSummary {
  return {
    id: row.id,
    name: row.name,
    stationId: row.station_id,
    stationCode: row.station_code,
    groupId: row.group_id,
    groupName: row.group_name,
    rateMode: row.rate_mode ?? 'flat',
    tiers: (row.tiers ?? []).map((t) => ({
      upToMinutes: Number(t.up_to_minutes),
      priceCents: Number(t.price_cents),
    })),
    daysOfWeek: row.days_of_week,
    startTime: row.start_time,
    endTime: row.end_time,
    rateCentsPerHour: Number(row.rate_cents_per_hour),
    billingIncrementMinutes: row.billing_increment_minutes,
    minimumChargeCents: Number(row.minimum_charge_cents),
    minimumMinutes: row.minimum_minutes,
    freeMinutes: row.free_minutes,
    roundingMode: row.rounding_mode,
    roundingIncrementCents: Number(row.rounding_increment_cents),
    isHappyHour: row.is_happy_hour,
    priority: row.priority,
    isActive: row.is_active,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapPackage(row: PackageRow): GamingPackageSummary {
  return {
    id: row.id,
    name: row.name,
    durationMinutes: row.duration_minutes,
    priceCents: Number(row.price_cents),
    stationIds: row.station_ids,
    groupId: row.group_id,
    groupName: row.group_name,
    daysOfWeek: row.days_of_week,
    startTime: row.start_time,
    endTime: row.end_time,
    isPromotional: row.is_promotional,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    isActive: row.is_active,
    sortOrder: row.sort_order,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface ResolvedTerms {
  rule: PricingRuleSummary | null;
  terms: PricingTerms;
}

export class PricingService {
  constructor(
    private readonly pool: DbPool,
    private readonly settings: SettingsService,
  ) {}

  // ─── Rules ───────────────────────────────────────────────────────────────────

  async listRules(db: Queryable = this.pool): Promise<PricingRuleSummary[]> {
    const result = await db.query<RuleRow>(
      `${RULE_SELECT} ORDER BY r.station_id NULLS FIRST, r.priority DESC, r.created_at`,
    );
    return result.rows.map(mapRule);
  }

  async getRule(id: string, db: Queryable = this.pool): Promise<PricingRuleSummary> {
    const result = await db.query<RuleRow>(`${RULE_SELECT} WHERE r.id = $1`, [id]);
    if (!result.rows[0]) throw notFound('Pricing rule');
    return mapRule(result.rows[0]);
  }

  async createRule(input: PricingRuleInput, actor: AuditActor): Promise<PricingRuleSummary> {
    const inserted = await withTransaction(this.pool, async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO pricing_rules (name, station_id, group_id, rate_mode, days_of_week, start_time, end_time,
           rate_cents_per_hour, billing_increment_minutes, minimum_charge_cents, minimum_minutes, rounding_mode,
           rounding_increment_cents, is_happy_hour, priority, is_active, valid_from, valid_to, created_by,
           free_minutes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [
          input.name,
          input.stationId,
          input.groupId ?? null,
          input.rateMode ?? 'flat',
          input.daysOfWeek,
          input.startTime,
          input.endTime,
          input.rateCentsPerHour,
          input.billingIncrementMinutes,
          input.minimumChargeCents,
          input.minimumMinutes,
          input.roundingMode,
          input.roundingIncrementCents,
          input.isHappyHour,
          input.priority,
          input.isActive,
          input.validFrom,
          input.validTo,
          actor.userId ?? null,
          input.freeMinutes ?? 0,
        ],
      );
      const id = ins.rows[0]!.id;
      await this.replaceTiers(client, id, input.tiers ?? []);
      return ins;
    });
    const rule = await this.getRule(inserted.rows[0]!.id);
    await recordAudit(this.pool, actor, {
      action: 'pricing.rule.create',
      entityType: 'pricing_rule',
      entityId: rule.id,
      details: { name: rule.name, rateCentsPerHour: rule.rateCentsPerHour },
    });
    return rule;
  }

  async updateRule(
    id: string,
    patch: UpdatePricingRuleInput,
    actor: AuditActor,
  ): Promise<PricingRuleSummary> {
    const current = await this.getRule(id);
    const next = { ...current, ...patch };
    if ((next.startTime === null) !== (next.endTime === null)) {
      throw badRequest('startTime and endTime must be given together');
    }
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE pricing_rules SET name=$2, station_id=$3, group_id=$4, rate_mode=$5, days_of_week=$6,
           start_time=$7, end_time=$8,
           rate_cents_per_hour=$9, billing_increment_minutes=$10, minimum_charge_cents=$11, minimum_minutes=$12,
           rounding_mode=$13, rounding_increment_cents=$14, is_happy_hour=$15, priority=$16, is_active=$17,
           valid_from=$18, valid_to=$19, free_minutes=$20
         WHERE id = $1`,
        [
          id,
          next.name,
          next.stationId,
          next.groupId ?? null,
          next.rateMode ?? 'flat',
          next.daysOfWeek,
          next.startTime,
          next.endTime,
          next.rateCentsPerHour,
          next.billingIncrementMinutes,
          next.minimumChargeCents,
          next.minimumMinutes,
          next.roundingMode,
          next.roundingIncrementCents,
          next.isHappyHour,
          next.priority,
          next.isActive,
          next.validFrom,
          next.validTo,
          next.freeMinutes ?? 0,
        ],
      );
      await this.replaceTiers(client, id, next.tiers ?? []);
    });
    await recordAudit(this.pool, actor, {
      action: 'pricing.rule.update',
      entityType: 'pricing_rule',
      entityId: id,
      details: { changes: patch },
    });
    return this.getRule(id);
  }

  async deleteRule(id: string, actor: AuditActor): Promise<void> {
    const rule = await this.getRule(id);
    const used = await this.pool.query(
      'SELECT 1 FROM gaming_sessions WHERE pricing_rule_id = $1 LIMIT 1',
      [id],
    );
    if (used.rowCount) {
      // Keep history intact: rules referenced by sessions are deactivated, not removed.
      await this.pool.query('UPDATE pricing_rules SET is_active = false WHERE id = $1', [id]);
    } else {
      await this.pool.query('DELETE FROM pricing_rules WHERE id = $1', [id]);
    }
    await recordAudit(this.pool, actor, {
      action: 'pricing.rule.delete',
      entityType: 'pricing_rule',
      entityId: id,
      details: { name: rule.name, deactivatedOnly: Boolean(used.rowCount) },
    });
  }

  /** 0.44.0: the ladder of a rule. The table is always replaced wholesale, atomically with the rule. */
  private async replaceTiers(
    client: Queryable,
    ruleId: string,
    tiers: { upToMinutes: number; priceCents: number }[],
  ): Promise<void> {
    await client.query('DELETE FROM pricing_tiers WHERE rule_id = $1', [ruleId]);
    const sorted = [...tiers].sort((a, b) => a.upToMinutes - b.upToMinutes);
    for (const tier of sorted) {
      await client.query(
        'INSERT INTO pricing_tiers (rule_id, up_to_minutes, price_cents) VALUES ($1, $2, $3)',
        [ruleId, tier.upToMinutes, tier.priceCents],
      );
    }
  }

  /**
   * The group of a station (null: no group, or unknown PC).
   * PC time sold at the till has no station yet — the sale calls the quote with no PC
   * (empty id): there is no group to look up, and `''` is not a uuid.
   */
  private async groupOfStation(stationId: string | null | undefined, db: Queryable): Promise<string | null> {
    if (!stationId) return null;
    const r = await db.query<{ group_id: string | null }>(
      'SELECT group_id FROM stations WHERE id = $1',
      [stationId],
    );
    return r.rows[0]?.group_id ?? null;
  }

  /** Terms in force for a station at `at`. Falls back to a zero rate when no rule matches. */
  async resolveTerms(
    stationId: string,
    at: Date = new Date(),
    db: Queryable = this.pool,
  ): Promise<ResolvedTerms> {
    const rules = await this.listRules(db);
    const groupId = await this.groupOfStation(stationId, db);
    const timeZone = await this.settings.get('locale.timezone');
    const clock = localClock(at, safeTimeZone(timeZone));
    const candidates: (PricingRuleLike & { summary: PricingRuleSummary })[] = rules.map((r) => ({
      ...r,
      tiers: r.rateMode === 'ladder' ? r.tiers : undefined,
      summary: r,
    }));
    const rule = selectPricingRule(candidates, stationId, clock, groupId);
    if (!rule) {
      return {
        rule: null,
        terms: {
          rateCentsPerHour: 0,
          billingIncrementMinutes: 1,
          minimumMinutes: 0,
          minimumChargeCents: 0,
          roundingMode: 'up',
          roundingIncrementCents: 1,
        },
      };
    }
    return { rule: rule.summary, terms: termsOf(rule) };
  }

  // ─── Packages ────────────────────────────────────────────────────────────────

  async listPackages(db: Queryable = this.pool): Promise<GamingPackageSummary[]> {
    const result = await db.query<PackageRow>(
      `${PACKAGE_SELECT} ORDER BY p.sort_order, p.duration_minutes`,
    );
    return result.rows.map(mapPackage);
  }

  async getPackage(id: string, db: Queryable = this.pool): Promise<GamingPackageSummary> {
    const result = await db.query<PackageRow>(`${PACKAGE_SELECT} WHERE p.id = $1`, [id]);
    if (!result.rows[0]) throw notFound('Package');
    return mapPackage(result.rows[0]);
  }

  /** Packages a station may buy right now (active, station allowed, inside the time window). */
  async availablePackages(
    stationId: string,
    at: Date = new Date(),
  ): Promise<GamingPackageSummary[]> {
    const all = await this.listPackages();
    const groupId = await this.groupOfStation(stationId, this.pool);
    const clock = localClock(at, safeTimeZone(await this.settings.get('locale.timezone')));
    return all.filter((p) => this.packageAvailable(p, stationId, clock, groupId));
  }

  packageAvailable(
    p: GamingPackageSummary,
    stationId: string,
    clock: ReturnType<typeof localClock>,
    groupId: string | null = null,
  ): boolean {
    if (!p.isActive) return false;
    if (p.stationIds && !p.stationIds.includes(stationId)) return false;
    if (p.groupId && p.groupId !== groupId) return false;
    const like: PricingRuleLike = {
      id: p.id,
      stationId: null,
      daysOfWeek: p.daysOfWeek,
      startTime: p.startTime,
      endTime: p.endTime,
      priority: 0,
      isActive: p.isActive,
      validFrom: p.validFrom,
      validTo: p.validTo,
      rateCentsPerHour: 0,
      billingIncrementMinutes: 1,
      minimumMinutes: 0,
      minimumChargeCents: 0,
      roundingMode: 'up',
      roundingIncrementCents: 1,
    };
    return selectPricingRule([like], stationId, clock) !== null;
  }

  async createPackage(input: GamingPackageInput, actor: AuditActor): Promise<GamingPackageSummary> {
    const inserted = await this.pool.query<{ id: string }>(
      `INSERT INTO gaming_packages (name, duration_minutes, price_cents, station_ids, group_id, days_of_week, start_time,
         end_time, is_promotional, valid_from, valid_to, is_active, sort_order, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [
        input.name,
        input.durationMinutes,
        input.priceCents,
        input.stationIds,
        input.groupId ?? null,
        input.daysOfWeek,
        input.startTime,
        input.endTime,
        input.isPromotional,
        input.validFrom,
        input.validTo,
        input.isActive,
        input.sortOrder,
        actor.userId ?? null,
      ],
    );
    const pkg = await this.getPackage(inserted.rows[0]!.id);
    await recordAudit(this.pool, actor, {
      action: 'pricing.package.create',
      entityType: 'gaming_package',
      entityId: pkg.id,
      details: { name: pkg.name, durationMinutes: pkg.durationMinutes, priceCents: pkg.priceCents },
    });
    return pkg;
  }

  async updatePackage(
    id: string,
    patch: UpdateGamingPackageInput,
    actor: AuditActor,
  ): Promise<GamingPackageSummary> {
    const current = await this.getPackage(id);
    const next = { ...current, ...patch };
    await this.pool.query(
      `UPDATE gaming_packages SET name=$2, duration_minutes=$3, price_cents=$4, station_ids=$5, group_id=$6, days_of_week=$7,
         start_time=$8, end_time=$9, is_promotional=$10, valid_from=$11, valid_to=$12, is_active=$13, sort_order=$14
       WHERE id = $1`,
      [
        id,
        next.name,
        next.durationMinutes,
        next.priceCents,
        next.stationIds,
        next.groupId ?? null,
        next.daysOfWeek,
        next.startTime,
        next.endTime,
        next.isPromotional,
        next.validFrom,
        next.validTo,
        next.isActive,
        next.sortOrder,
      ],
    );
    await recordAudit(this.pool, actor, {
      action: 'pricing.package.update',
      entityType: 'gaming_package',
      entityId: id,
      details: { changes: patch },
    });
    return this.getPackage(id);
  }

  async deletePackage(id: string, actor: AuditActor): Promise<void> {
    const pkg = await this.getPackage(id);
    const used = await this.pool.query(
      'SELECT 1 FROM gaming_sessions WHERE package_id = $1 LIMIT 1',
      [id],
    );
    if (used.rowCount)
      await this.pool.query('UPDATE gaming_packages SET is_active = false WHERE id = $1', [id]);
    else await this.pool.query('DELETE FROM gaming_packages WHERE id = $1', [id]);
    await recordAudit(this.pool, actor, {
      action: 'pricing.package.delete',
      entityType: 'gaming_package',
      entityId: id,
      details: { name: pkg.name, deactivatedOnly: Boolean(used.rowCount) },
    });
  }
}

export function safeTimeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
