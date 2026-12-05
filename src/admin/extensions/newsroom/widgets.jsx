/**
 * Newsroom widgets for the admin home page.
 * Data: GET /newsroom/dashboard (src/plugins/newsroom/strapi-server.js),
 * fetched once and shared by all widgets.
 */
import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Flex, Grid, LinkButton, Typography } from '@strapi/design-system';
import { ExternalLink, Images, Message, Plus } from '@strapi/icons';
import { useFetchClient, Widget } from '@strapi/strapi/admin';

const BRAND = '#eb0254';
const CACHE_MS = 30 * 1000;
const NEW_ARTICLE_URL = '/content-manager/collection-types/api::article.article/create?plugins[i18n][locale]=bn-BD';
const SITE_URL = 'https://shottyodharaprotidin.com';

// ─── Shared data ─────────────────────────────────────────────────────────────
let cache = { promise: null, at: 0 };

function useNewsroom() {
  const { get } = useFetchClient();
  const [state, setState] = useState({ loading: true, data: null, error: null });

  useEffect(() => {
    let alive = true;
    if (!cache.promise || Date.now() - cache.at > CACHE_MS) {
      cache = { at: Date.now(), promise: get('/newsroom/dashboard').then((res) => res.data) };
    }
    cache.promise.then(
      (data) => alive && setState({ loading: false, data, error: null }),
      (error) => {
        cache = { promise: null, at: 0 };
        if (alive) setState({ loading: false, data: null, error });
      },
    );
    return () => {
      alive = false;
    };
  }, [get]);

  return state;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
  ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  : null;

function timeAgo(value) {
  if (!value) return '';
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      const n = Math.round(seconds / size);
      return rtf ? rtf.format(n, unit) : `${Math.abs(n)} ${unit}s ago`;
    }
  }
  return 'just now';
}

const fmt = (n) => Number(n || 0).toLocaleString('en-US');

function SectionLabel({ children, right }) {
  return (
    <Flex justifyContent="space-between" alignItems="center" paddingBottom={2}>
      <Typography variant="sigma" textColor="neutral600">{children}</Typography>
      {right}
    </Flex>
  );
}

function ItemLink({ to, title, meta, badge }) {
  return (
    <Box
      tag={RouterLink}
      to={to}
      display="block"
      paddingTop={2}
      paddingBottom={2}
      style={{ textDecoration: 'none', borderBottom: '1px solid var(--newsroom-divider, rgba(128,128,128,.15))' }}
    >
      <Flex justifyContent="space-between" alignItems="flex-start" gap={2}>
        <Box style={{ minWidth: 0 }}>
          <Typography
            variant="omega"
            fontWeight="semiBold"
            textColor="neutral800"
            ellipsis
            style={{ display: 'block' }}
            title={title}
          >
            {title || '(untitled)'}
          </Typography>
          {meta ? (
            <Typography variant="pi" textColor="neutral500">{meta}</Typography>
          ) : null}
        </Box>
        {badge}
      </Flex>
    </Box>
  );
}

function StatTile({ label, value, sub, accent }) {
  return (
    <Box
      padding={3}
      hasRadius
      background="neutral100"
      style={accent ? { borderLeft: `3px solid ${BRAND}` } : undefined}
    >
      <Typography variant="pi" textColor="neutral600" style={{ display: 'block' }}>{label}</Typography>
      <Typography variant="alpha" textColor="neutral800" style={{ display: 'block', lineHeight: 1.15 }}>
        {value}
      </Typography>
      {sub ? <Typography variant="pi" textColor="neutral500">{sub}</Typography> : null}
    </Box>
  );
}

function Gate({ state, children }) {
  if (state.loading) return <Widget.Loading />;
  if (state.error || !state.data) return <Widget.Error />;
  return children(state.data);
}

// ─── 1. Newsroom stats ───────────────────────────────────────────────────────
export function StatsWidget() {
  const state = useNewsroom();
  return (
    <Gate state={state}>
      {({ stats }) => {
        if (!stats) return <Widget.Error />;
        const max = Math.max(1, ...stats.categoriesThisWeek.map((c) => c.count));
        return (
          <Flex direction="column" alignItems="stretch" gap={4}>
            <Grid.Root gap={2}>
              <Grid.Item col={3} s={6} xs={6} direction="column" alignItems="stretch">
                <StatTile accent label="Published today" value={fmt(stats.today.bn)} sub={`English: ${fmt(stats.today.en)}`} />
              </Grid.Item>
              <Grid.Item col={3} s={6} xs={6} direction="column" alignItems="stretch">
                <StatTile label="Last 7 days" value={fmt(stats.week.bn)} sub={`English: ${fmt(stats.week.en)}`} />
              </Grid.Item>
              <Grid.Item col={3} s={6} xs={6} direction="column" alignItems="stretch">
                <StatTile label="Unpublished drafts" value={fmt(stats.drafts)} sub="Bangla" />
              </Grid.Item>
              <Grid.Item col={3} s={6} xs={6} direction="column" alignItems="stretch">
                <StatTile label="Scheduled" value={fmt(stats.scheduled)} sub="Releases" />
              </Grid.Item>
            </Grid.Root>

            <Box>
              <SectionLabel right={<Typography variant="pi" textColor="neutral500">{fmt(stats.total.bn)} Bangla · {fmt(stats.total.en)} English in total</Typography>}>
                By category · last 7 days
              </SectionLabel>
              {stats.categoriesThisWeek.length === 0 ? (
                <Typography variant="omega" textColor="neutral500">No articles published this week.</Typography>
              ) : (
                <Flex direction="column" alignItems="stretch" gap={2}>
                  {stats.categoriesThisWeek.map((c) => (
                    <Flex key={c.slug} gap={3} alignItems="center">
                      <Box style={{ width: '34%', minWidth: 0 }}>
                        <Typography variant="omega" textColor="neutral700" ellipsis style={{ display: 'block' }}>{c.name}</Typography>
                      </Box>
                      <Box style={{ flex: 1 }} background="neutral150" hasRadius>
                        <Box
                          hasRadius
                          style={{ width: `${Math.max(4, (c.count / max) * 100)}%`, height: 8, background: BRAND }}
                        />
                      </Box>
                      <Box style={{ width: 32, textAlign: 'right' }}>
                        <Typography variant="omega" fontWeight="bold" textColor="neutral800">{c.count}</Typography>
                      </Box>
                    </Flex>
                  ))}
                </Flex>
              )}
            </Box>
          </Flex>
        );
      }}
    </Gate>
  );
}

// ─── 2. English edition / translation queue ─────────────────────────────────
export function TranslationWidget() {
  const state = useNewsroom();
  return (
    <Gate state={state}>
      {({ translation: t }) => {
        if (!t) return <Widget.Error />;
        const modelName = String(t.model || '')
          .replace(/^claude-/, 'Claude ')
          .replace(/-(\d+)-(\d+)$/, ' $1.$2')
          .replace(/\b(opus|sonnet|haiku)\b/i, (m) => m[0].toUpperCase() + m.slice(1));
        return (
          <Flex direction="column" alignItems="stretch" gap={4}>
            <Flex gap={2} wrap="wrap">
              <Badge active={t.enabled}>{t.enabled ? 'Auto-translate on' : 'Auto-translate off'}</Badge>
              <Badge>{modelName}</Badge>
              <Badge>{t.autoPublish ? 'Publishes automatically' : 'Drafts for review'}</Badge>
            </Flex>

            <Grid.Root gap={2}>
              <Grid.Item col={4} s={4} xs={12} direction="column" alignItems="stretch">
                <StatTile accent label="Awaiting review" value={fmt(t.queueCount)} sub="English drafts" />
              </Grid.Item>
              <Grid.Item col={4} s={4} xs={12} direction="column" alignItems="stretch">
                <StatTile label="Not in English" value={fmt(t.untranslatedLast30Days)} sub="Bangla, last 30 days" />
              </Grid.Item>
              <Grid.Item col={4} s={4} xs={12} direction="column" alignItems="stretch">
                <StatTile
                  label={`Claude spend · ${t.month}`}
                  value={`$${Number(t.usage.costUsd || 0).toFixed(2)}`}
                  sub={`${fmt(t.usage.translations)} translations`}
                />
              </Grid.Item>
            </Grid.Root>

            {t.failures.length > 0 && (
              <Box>
                <SectionLabel>Failed translations</SectionLabel>
                {t.failures.map((f) => (
                  <ItemLink
                    key={f.documentId}
                    to={f.editUrl}
                    title={f.title}
                    meta={`${timeAgo(f.at)} · ${f.error}`}
                    badge={<Badge textColor="danger600" backgroundColor="danger100">Failed</Badge>}
                  />
                ))}
              </Box>
            )}

            <Box>
              <SectionLabel>English drafts to review</SectionLabel>
              {t.queue.length === 0 ? (
                <Typography variant="omega" textColor="neutral500">Nothing waiting — the English edition is up to date.</Typography>
              ) : (
                t.queue.map((q) => (
                  <ItemLink key={q.documentId} to={q.editUrl} title={q.title} meta={`Updated ${timeAgo(q.updatedAt)}`} />
                ))
              )}
            </Box>
          </Flex>
        );
      }}
    </Gate>
  );
}

// ─── 3. Quick actions + recent work ─────────────────────────────────────────
export function QuickActionsWidget() {
  const state = useNewsroom();
  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Grid.Root gap={2}>
        <Grid.Item col={6} s={6} xs={12} direction="column" alignItems="stretch">
          <LinkButton tag={RouterLink} to={NEW_ARTICLE_URL} startIcon={<Plus />} size="L" fullWidth>
            New article
          </LinkButton>
        </Grid.Item>
        <Grid.Item col={6} s={6} xs={12} direction="column" alignItems="stretch">
          <LinkButton tag={RouterLink} to="/plugins/upload" variant="secondary" startIcon={<Images />} size="L" fullWidth>
            Media library
          </LinkButton>
        </Grid.Item>
        <Grid.Item col={6} s={6} xs={12} direction="column" alignItems="stretch">
          <LinkButton tag={RouterLink} to="/plugins/comments" variant="tertiary" startIcon={<Message />} fullWidth>
            Moderate comments
          </LinkButton>
        </Grid.Item>
        <Grid.Item col={6} s={6} xs={12} direction="column" alignItems="stretch">
          <LinkButton href={SITE_URL} target="_blank" rel="noopener noreferrer" variant="tertiary" endIcon={<ExternalLink />} fullWidth>
            View website
          </LinkButton>
        </Grid.Item>
      </Grid.Root>

      <Gate state={state}>
        {({ recent }) => {
          if (!recent) return <Widget.Error />;
          return (
            <Flex direction="column" alignItems="stretch" gap={4}>
              <Box>
                <SectionLabel>Latest published</SectionLabel>
                {recent.published.map((a) => (
                  <ItemLink
                    key={a.documentId}
                    to={a.editUrl}
                    title={a.title}
                    meta={[timeAgo(a.publishedAt), a.category, a.author].filter(Boolean).join(' · ')}
                  />
                ))}
              </Box>
              <Box>
                <SectionLabel>Recently edited drafts</SectionLabel>
                {recent.drafts.length === 0 ? (
                  <Typography variant="omega" textColor="neutral500">No drafts in progress.</Typography>
                ) : (
                  recent.drafts.map((d) => (
                    <ItemLink
                      key={d.documentId}
                      to={d.editUrl}
                      title={d.title}
                      meta={[timeAgo(d.updatedAt), d.editor].filter(Boolean).join(' · ')}
                      badge={d.isLive ? <Badge>Live · edited</Badge> : <Badge textColor="warning700" backgroundColor="warning100">Draft</Badge>}
                    />
                  ))
                )}
              </Box>
            </Flex>
          );
        }}
      </Gate>
    </Flex>
  );
}

// ─── 4. Comments + top stories ───────────────────────────────────────────────
export function EngagementWidget() {
  const state = useNewsroom();
  return (
    <Gate state={state}>
      {({ comments, topStories }) => (
        <Flex direction="column" alignItems="stretch" gap={4}>
          <Box>
            <SectionLabel
              right={comments && comments.pendingCount > 0 ? (
                <Badge textColor="danger600" backgroundColor="danger100">{comments.pendingCount} pending</Badge>
              ) : null}
            >
              Comments awaiting moderation
            </SectionLabel>
            {!comments ? (
              <Typography variant="omega" textColor="neutral500">Comments are unavailable.</Typography>
            ) : comments.pending.length === 0 ? (
              <Typography variant="omega" textColor="neutral500">All caught up — no comments waiting.</Typography>
            ) : (
              comments.pending.map((c) => (
                <ItemLink
                  key={c.id}
                  to="/plugins/comments"
                  title={`“${c.content}”`}
                  meta={[c.author, c.article ? `on ${c.article}` : null, timeAgo(c.createdAt)].filter(Boolean).join(' · ')}
                />
              ))
            )}
          </Box>

          <Box>
            <SectionLabel>Most shared stories</SectionLabel>
            {!topStories || topStories.length === 0 ? (
              <Typography variant="omega" textColor="neutral500">No shares recorded yet.</Typography>
            ) : (
              topStories.map((s, i) => (
                <ItemLink
                  key={s.documentId}
                  to={s.editUrl}
                  title={`${i + 1}. ${s.title}`}
                  meta={`${fmt(s.shares)} shares · ${fmt(s.likes)} likes`}
                />
              ))
            )}
          </Box>
        </Flex>
      )}
    </Gate>
  );
}
