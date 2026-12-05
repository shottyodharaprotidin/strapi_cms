'use strict';

/**
 * Newsroom plugin (server only).
 *
 * GET /newsroom/dashboard (admin session required) returns everything the
 * admin home-page widgets show, in one request: publishing stats, the English
 * translation queue and Claude spend, recent articles and drafts, comments
 * awaiting moderation and the most-shared stories.
 *
 * Queries are PostgreSQL (production). Each section fails independently, so
 * one broken query never blanks the whole dashboard.
 */

const BN = 'bn-BD';
const EN = 'en';
const TZ = 'Asia/Dhaka';

const editUrl = (documentId, locale) =>
  `/content-manager/collection-types/api::article.article/${documentId}?plugins[i18n][locale]=${locale}`;

async function section(strapi, name, fn) {
  try {
    return await fn();
  } catch (err) {
    strapi.log.warn(`Newsroom dashboard: "${name}" failed: ${err && err.message}`);
    return null;
  }
}

async function stats(knex) {
  const row = (await knex.raw(`
    with b as (
      select (date_trunc('day', now() at time zone ?) at time zone ?) as today,
             now() - interval '7 days' as week
    )
    select
      count(distinct a.document_id) filter (where a.locale = ? and a.published_at >= b.today) as bn_today,
      count(distinct a.document_id) filter (where a.locale = ? and a.published_at >= b.today) as en_today,
      count(distinct a.document_id) filter (where a.locale = ? and a.published_at >= b.week)  as bn_week,
      count(distinct a.document_id) filter (where a.locale = ? and a.published_at >= b.week)  as en_week,
      count(distinct a.document_id) filter (where a.locale = ?) as bn_total,
      count(distinct a.document_id) filter (where a.locale = ?) as en_total
    from articles a, b
    where a.published_at is not null
  `, [TZ, TZ, BN, EN, BN, EN, BN, EN])).rows[0];

  const drafts = (await knex.raw(`
    select count(*) as n from (
      select document_id from articles where locale = ?
      group by document_id
      having count(*) filter (where published_at is not null) = 0
    ) x
  `, [BN])).rows[0];

  const scheduled = (await knex.raw(`
    select count(*) as n from strapi_releases
    where released_at is null and scheduled_at is not null and scheduled_at > now()
  `)).rows[0];

  const categories = (await knex.raw(`
    select c.name, c.slug, count(distinct a.document_id) as n
    from articles a
    join articles_category_lnk l on l.article_id = a.id
    join categories c on c.id = l.category_id
    where a.locale = ? and a.published_at is not null and a.published_at >= now() - interval '7 days'
    group by c.name, c.slug
    order by n desc
    limit 8
  `, [BN])).rows;

  const n = (v) => Number(v || 0);
  return {
    today: { bn: n(row.bn_today), en: n(row.en_today) },
    week: { bn: n(row.bn_week), en: n(row.en_week) },
    total: { bn: n(row.bn_total), en: n(row.en_total) },
    drafts: n(drafts.n),
    scheduled: n(scheduled.n),
    categoriesThisWeek: categories.map((c) => ({ name: c.name, slug: c.slug, count: n(c.n) })),
  };
}

async function translation(strapi, knex) {
  const queue = (await knex.raw(`
    select e.document_id, e.title, e.updated_at
    from articles e
    where e.locale = ? and e.published_at is null
      and not exists (
        select 1 from articles p
        where p.document_id = e.document_id and p.locale = ? and p.published_at is not null
      )
    order by e.updated_at desc
    limit 8
  `, [EN, EN])).rows;

  const queueCount = (await knex.raw(`
    select count(*) as n from articles e
    where e.locale = ? and e.published_at is null
      and not exists (
        select 1 from articles p
        where p.document_id = e.document_id and p.locale = ? and p.published_at is not null
      )
  `, [EN, EN])).rows[0];

  const untranslated = (await knex.raw(`
    select count(distinct b.document_id) as n
    from articles b
    where b.locale = ? and b.published_at is not null
      and b.published_at >= now() - interval '30 days'
      and not exists (select 1 from articles e where e.document_id = b.document_id and e.locale = ?)
  `, [BN, EN])).rows[0];

  const store = strapi.store({ type: 'core', name: 'claude-translate' });
  const month = new Date().toISOString().slice(0, 7);
  const usage = (await store.get({ key: `usage:${month}` })) || {};
  const failures = (await store.get({ key: 'failures' })) || [];

  const truthy = (v) => ['true', '1', 'yes', 'on'].includes(String(v || '').toLowerCase());
  return {
    enabled: !!process.env.ANTHROPIC_API_KEY && truthy(process.env.AUTO_TRANSLATE_ENABLED),
    autoPublish: truthy(process.env.AUTO_TRANSLATE_PUBLISH),
    model: process.env.TRANSLATE_MODEL || 'claude-opus-5-5',
    queueCount: Number(queueCount.n || 0),
    queue: queue.map((r) => ({
      documentId: r.document_id,
      title: r.title,
      updatedAt: r.updated_at,
      editUrl: editUrl(r.document_id, EN),
    })),
    untranslatedLast30Days: Number(untranslated.n || 0),
    month,
    usage: {
      translations: usage.translations || 0,
      inputTokens: usage.inputTokens || 0,
      outputTokens: usage.outputTokens || 0,
      costUsd: usage.costUsd || 0,
    },
    failures: failures.slice(0, 5).map((f) => ({ ...f, editUrl: editUrl(f.documentId, BN) })),
  };
}

async function recent(knex) {
  const published = (await knex.raw(`
    select distinct on (a.document_id)
      a.document_id, a.title, a.published_at, c.name as category, au.name as author
    from articles a
    left join articles_category_lnk cl on cl.article_id = a.id
    left join categories c on c.id = cl.category_id
    left join articles_author_lnk al on al.article_id = a.id
    left join authors au on au.id = al.author_id
    where a.locale = ? and a.published_at is not null
    order by a.document_id, a.published_at desc
  `, [BN])).rows
    .sort((x, y) => new Date(y.published_at) - new Date(x.published_at))
    .slice(0, 6);

  const drafts = (await knex.raw(`
    select d.document_id, d.title, d.updated_at,
           trim(coalesce(u.firstname, '') || ' ' || coalesce(u.lastname, '')) as editor,
           exists (
             select 1 from articles p
             where p.document_id = d.document_id and p.locale = d.locale and p.published_at is not null
           ) as is_live
    from articles d
    left join admin_users u on u.id = d.updated_by_id
    where d.locale = ? and d.published_at is null
    order by d.updated_at desc
    limit 6
  `, [BN])).rows;

  return {
    published: published.map((r) => ({
      documentId: r.document_id,
      title: r.title,
      publishedAt: r.published_at,
      category: r.category,
      author: r.author,
      editUrl: editUrl(r.document_id, BN),
    })),
    drafts: drafts.map((r) => ({
      documentId: r.document_id,
      title: r.title,
      updatedAt: r.updated_at,
      editor: r.editor || null,
      isLive: !!r.is_live,
      editUrl: editUrl(r.document_id, BN),
    })),
  };
}

async function comments(knex) {
  const pendingCount = (await knex.raw(`
    select count(*) as n from plugin_comments_comments
    where approval_status = 'PENDING' and coalesce(removed, false) = false and coalesce(blocked, false) = false
  `)).rows[0];

  const pending = (await knex.raw(`
    select c.id, left(c.content, 160) as content, c.author_name, c.created_at,
           (select a.title from articles a
             where 'api::article.article:' || a.document_id = c.related
             order by a.published_at desc nulls last limit 1) as article_title
    from plugin_comments_comments c
    where c.approval_status = 'PENDING' and coalesce(c.removed, false) = false and coalesce(c.blocked, false) = false
    order by c.created_at desc
    limit 5
  `)).rows;

  return {
    pendingCount: Number(pendingCount.n || 0),
    pending: pending.map((r) => ({
      id: r.id,
      content: r.content,
      author: r.author_name,
      createdAt: r.created_at,
      article: r.article_title,
    })),
  };
}

async function topStories(knex) {
  const rows = (await knex.raw(`
    select a.document_id,
           max(a.title) filter (where a.locale = ?) as bn_title,
           max(a.title) as any_title,
           max(coalesce(s.facebook,0) + coalesce(s.twitter,0) + coalesce(s.linkedin,0)
               + coalesce(s.pinterest,0) + coalesce(s.whatsapp,0)) as shares,
           max(coalesce(s.likes, 0)) as likes
    from share_counts s
    join share_counts_article_lnk l on l.share_count_id = s.id
    join articles a on a.id = l.article_id
    group by a.document_id
    order by max(coalesce(s.facebook,0) + coalesce(s.twitter,0) + coalesce(s.linkedin,0)
               + coalesce(s.pinterest,0) + coalesce(s.whatsapp,0) + coalesce(s.likes,0)) desc
    limit 5
  `, [BN])).rows;

  return rows.map((r) => ({
    documentId: r.document_id,
    title: r.bn_title || r.any_title,
    shares: Number(r.shares || 0),
    likes: Number(r.likes || 0),
    editUrl: editUrl(r.document_id, BN),
  }));
}

const controllers = {
  dashboard: ({ strapi }) => ({
    async get(ctx) {
      const knex = strapi.db.connection;
      const [s, t, r, c, top] = await Promise.all([
        section(strapi, 'stats', () => stats(knex)),
        section(strapi, 'translation', () => translation(strapi, knex)),
        section(strapi, 'recent', () => recent(knex)),
        section(strapi, 'comments', () => comments(knex)),
        section(strapi, 'topStories', () => topStories(knex)),
      ]);
      ctx.set('Cache-Control', 'no-store');
      ctx.body = {
        generatedAt: new Date().toISOString(),
        stats: s,
        translation: t,
        recent: r,
        comments: c,
        topStories: top,
      };
    },
  }),
};

module.exports = () => ({
  register() {},
  bootstrap() {},
  controllers,
  routes: {
    admin: {
      type: 'admin',
      routes: [
        {
          method: 'GET',
          path: '/dashboard',
          handler: 'dashboard.get',
          config: { policies: ['admin::isAuthenticatedAdmin'] },
        },
      ],
    },
  },
});
