/**
 * Station groups (0.44.0): the managed, priced grouping of the PCs (e.g. "Fixed", "VIP"). The
 * free-text `stations.zone` migrated into these on install; a PC belongs to at most one group,
 * and a group colors its pin on the map, filters it, and prices it (pricing rules and packages
 * can target a group). Deleting a group detaches its PCs (theirs stay ungrouped) and its pricing
 * rules/packages fall back to their remaining target; nothing in the money history is touched.
 */
import { conflict, notFound } from '../errors.js';
import type {
  StationGroupInput,
  StationGroupSummary,
  UpdateStationGroupRequest,
} from '@likapcs/shared';
import type { DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import type { RealtimeHub } from '../realtime/hub.js';
import { recordAudit, type AuditActor } from './audit.js';
import type { StationsService } from './stations.js';

interface GroupRow {
  id: string;
  name: string;
  color: string;
  icon: StationGroupSummary['icon'];
  sort_order: number;
  station_count: string | number;
  created_at: Date;
  updated_at: Date;
}

const GROUP_SELECT = `
  SELECT g.id, g.name, g.color, g.icon, g.sort_order, g.created_at, g.updated_at,
         (SELECT COUNT(*)::int FROM stations s WHERE s.group_id = g.id) AS station_count
    FROM station_groups g`;

const normalize = (name: string) => name.trim().toLowerCase();

function mapGroup(row: GroupRow): StationGroupSummary {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    icon: row.icon,
    sortOrder: row.sort_order,
    stationCount: Number(row.station_count ?? 0),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class StationGroupsService {
  constructor(
    private readonly pool: DbPool,
    private readonly hub: RealtimeHub,
    private readonly stations: StationsService,
  ) {}

  async list(db: Queryable = this.pool): Promise<StationGroupSummary[]> {
    const result = await db.query<GroupRow>(`${GROUP_SELECT} ORDER BY g.sort_order, lower(g.name)`);
    return result.rows.map(mapGroup);
  }

  async getById(id: string, db: Queryable = this.pool): Promise<StationGroupSummary> {
    const result = await db.query<GroupRow>(`${GROUP_SELECT} WHERE g.id = $1`, [id]);
    const row = result.rows[0];
    if (!row) throw notFound('Group');
    return mapGroup(row);
  }

  async create(input: StationGroupInput, actor: AuditActor): Promise<StationGroupSummary> {
    const normalized = normalize(input.name);
    return withTransaction(this.pool, async (client) => {
      const clash = await client.query('SELECT 1 FROM station_groups WHERE normalized = $1', [
        normalized,
      ]);
      if (clash.rowCount)
        throw conflict(`A group named "${input.name.trim()}" already exists`, {
          field: 'name',
        });
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO station_groups (name, normalized, color, icon, sort_order)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          input.name.trim(),
          normalized,
          input.color ?? '#f59e0b',
          input.icon ?? 'tag',
          input.sortOrder ?? 0,
        ],
      );
      const id = inserted.rows[0]!.id;
      await recordAudit(client, actor, {
        action: 'station.group.create',
        entityType: 'station_group',
        entityId: id,
        details: { name: input.name.trim(), color: input.color, icon: input.icon },
      });
      return this.getById(id, client);
    });
  }

  async update(
    id: string,
    patch: UpdateStationGroupRequest,
    actor: AuditActor,
  ): Promise<StationGroupSummary> {
    const next = { ...(await this.getById(id)), ...patch };
    if (patch.name !== undefined) {
      const normalized = normalize(next.name);
      const clash = await this.pool.query(
        'SELECT 1 FROM station_groups WHERE normalized = $1 AND id <> $2',
        [normalized, id],
      );
      if (clash.rowCount)
        throw conflict(`A group named "${next.name.trim()}" already exists`, { field: 'name' });
    }
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE station_groups SET name = $2, normalized = $3, color = $4, icon = $5, sort_order = $6
          WHERE id = $1`,
        [id, next.name.trim(), normalize(next.name), next.color, next.icon, next.sortOrder],
      );
      await recordAudit(client, actor, {
        action: 'station.group.update',
        entityType: 'station_group',
        entityId: id,
        details: { changes: patch },
      });
    });
    await this.broadcastMembers(id);
    return this.getById(id);
  }

  /** Remove a group. Its PCs become ungrouped; rules/packages lose the group target. */
  async remove(id: string, actor: AuditActor): Promise<void> {
    const group = await this.getById(id);
    const members = await this.memberIds(id);
    // Detach first so every reference is gone in one transaction, then drop the group.
    await withTransaction(this.pool, async (client) => {
      await client.query(
        'UPDATE stations SET group_id = NULL, updated_at = now() WHERE group_id = $1',
        [id],
      );
      await client.query('UPDATE pricing_rules SET group_id = NULL WHERE group_id = $1', [id]);
      await client.query('UPDATE gaming_packages SET group_id = NULL WHERE group_id = $1', [id]);
      await client.query('DELETE FROM station_groups WHERE id = $1', [id]);
      await recordAudit(client, actor, {
        action: 'station.group.delete',
        entityType: 'station_group',
        entityId: id,
        details: { name: group.name, stationCount: members.length },
      });
    });
    for (const stationId of members) await this.stations.broadcastStation(stationId);
    this.hub.broadcastToAdmins('station.groups.changed', await this.list());
  }

  private async memberIds(id: string): Promise<string[]> {
    const result = await this.pool.query<{ id: string }>(
      'SELECT id FROM stations WHERE group_id = $1',
      [id],
    );
    return result.rows.map((r) => r.id);
  }

  /** The embedded group object changed shape — the Admin grid needs the fresh row. */
  private async broadcastMembers(id: string): Promise<void> {
    const members = await this.memberIds(id);
    for (const stationId of members) await this.stations.broadcastStation(stationId);
    this.hub.broadcastToAdmins('station.groups.changed', await this.list());
  }
}
