/**
 * Settings > Security > Two-factor login.
 * Turn authenticator-app codes on or off for your own account, get new backup
 * codes, and (super admins) see who has it on and switch it off for someone
 * who lost their phone. API: src/plugins/two-factor/strapi-server.js.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Badge, Box, Button, Field, Flex, Main, Table, Tbody, Td, Th, Thead, Tr, Typography,
} from '@strapi/design-system';
import { Layouts, useFetchClient, useNotification } from '@strapi/strapi/admin';

const errorText = (err) =>
  err?.response?.data?.error?.message || err?.message || 'Something went wrong. Try again.';

function Card({ children }) {
  return (
    <Box background="neutral0" hasRadius shadow="tableShadow" padding={7} marginBottom={6}>
      {children}
    </Box>
  );
}

function CodeField({ value, onChange, label = 'Code from your authenticator app', hint }) {
  return (
    <Field.Root hint={hint} width="260px">
      <Field.Label>{label}</Field.Label>
      <Field.Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={11}
        placeholder="123456"
      />
      {hint && <Field.Hint />}
    </Field.Root>
  );
}

function RecoveryCodes({ codes, onDone }) {
  const text = codes.join('\n');
  const download = () => {
    const blob = new Blob(
      [`Shottyodhara Protidin admin: two-factor backup codes\nEach code works once.\n\n${text}\n`],
      { type: 'text/plain' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'shottyodhara-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <Box>
      <Typography variant="delta" tag="h3">Save your backup codes</Typography>
      <Box paddingTop={2} paddingBottom={4}>
        <Typography textColor="neutral600">
          If you lose your phone, each of these codes lets you sign in once. Keep them somewhere safe;
          they will not be shown again.
        </Typography>
      </Box>
      <Box background="neutral100" hasRadius padding={4} marginBottom={4}>
        <Flex wrap="wrap" gap={3}>
          {codes.map((c) => (
            <Box key={c} width="140px">
              <Typography fontWeight="semiBold" style={{ fontFamily: 'monospace', fontSize: 15 }}>{c}</Typography>
            </Box>
          ))}
        </Flex>
      </Box>
      <Flex gap={2}>
        <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(text)}>Copy</Button>
        <Button variant="secondary" onClick={download}>Download</Button>
        <Button onClick={onDone}>I have saved them</Button>
      </Flex>
    </Box>
  );
}

function OwnAccount() {
  const { get, post } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [status, setStatus] = useState(null);
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [action, setAction] = useState(null); // 'disable' | 'recovery'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const { data } = await get('/two-factor/status');
    setStatus(data.data);
  }, [get]);

  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, [load]);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const start = () => run(async () => {
    const { data } = await post('/two-factor/setup');
    setSetup(data.data);
    setCode('');
  });

  const confirm = () => run(async () => {
    const { data } = await post('/two-factor/enable', { code });
    setCodes(data.data.recoveryCodes);
    setSetup(null);
    setCode('');
    toggleNotification({ type: 'success', message: 'Two-factor login is on.' });
  });

  const submitAction = () => run(async () => {
    if (action === 'disable') {
      await post('/two-factor/disable', { code });
      toggleNotification({ type: 'info', message: 'Two-factor login is off.' });
    } else {
      const { data } = await post('/two-factor/recovery-codes', { code });
      setCodes(data.data.recoveryCodes);
    }
    setAction(null);
    setCode('');
    await load();
  });

  if (!status) {
    return <Card><Typography>{error || 'Loading…'}</Typography></Card>;
  }

  if (codes) {
    return <Card><RecoveryCodes codes={codes} onDone={() => { setCodes(null); load(); }} /></Card>;
  }

  if (setup) {
    return (
      <Card>
        <Typography variant="delta" tag="h3">1. Scan this QR code</Typography>
        <Box paddingTop={2} paddingBottom={4}>
          <Typography textColor="neutral600">
            Open Google Authenticator, Microsoft Authenticator, Authy or 1Password on your phone, add an account
            and scan the code.
          </Typography>
        </Box>
        <Flex gap={6} alignItems="flex-start" wrap="wrap">
          <Box
            width="200px"
            height="200px"
            background="neutral0"
            style={{ border: '1px solid #eaeaef', borderRadius: 4 }}
            dangerouslySetInnerHTML={{ __html: setup.qrSvg }}
          />
          <Box style={{ maxWidth: 360 }}>
            <Typography variant="pi" textColor="neutral600">Can't scan it? Enter this key in the app instead:</Typography>
            <Box paddingTop={2}>
              <Typography fontWeight="semiBold" style={{ fontFamily: 'monospace', fontSize: 15, wordBreak: 'break-all' }}>
                {setup.secret}
              </Typography>
            </Box>
          </Box>
        </Flex>
        <Box paddingTop={6}>
          <Typography variant="delta" tag="h3">2. Enter the 6-digit code the app shows</Typography>
          <Box paddingTop={3}>
            <CodeField value={code} onChange={setCode} label="Code" />
          </Box>
          {error && <Box paddingTop={2}><Typography textColor="danger600">{error}</Typography></Box>}
          <Flex gap={2} paddingTop={4}>
            <Button onClick={confirm} loading={busy} disabled={code.trim().length < 6}>Turn on</Button>
            <Button variant="tertiary" onClick={() => { setSetup(null); setError(''); }}>Cancel</Button>
          </Flex>
        </Box>
      </Card>
    );
  }

  if (!status.enabled) {
    return (
      <Card>
        <Flex gap={3} paddingBottom={3}>
          <Typography variant="delta" tag="h3">Your account</Typography>
          <Badge>Off</Badge>
        </Flex>
        <Typography textColor="neutral600">
          With two-factor login, signing in needs your password and a 6-digit code from an app on your phone.
          Someone who learns your password still can't get in.
        </Typography>
        {error && <Box paddingTop={3}><Typography textColor="danger600">{error}</Typography></Box>}
        <Box paddingTop={5}>
          <Button onClick={start} loading={busy}>Set up two-factor login</Button>
        </Box>
      </Card>
    );
  }

  return (
    <Card>
      <Flex gap={3} paddingBottom={3}>
        <Typography variant="delta" tag="h3">Your account</Typography>
        <Badge active>On</Badge>
      </Flex>
      <Typography textColor="neutral600">
        On since {new Date(status.enabledAt).toLocaleDateString()}. Backup codes left: {status.recoveryCodesLeft} of 10.
      </Typography>
      {action ? (
        <Box paddingTop={5}>
          <CodeField
            value={code}
            onChange={setCode}
            hint={action === 'disable' ? 'Confirm with a code to turn two-factor login off.' : 'Confirm with a code to replace your backup codes.'}
          />
          {error && <Box paddingTop={2}><Typography textColor="danger600">{error}</Typography></Box>}
          <Flex gap={2} paddingTop={4}>
            <Button
              variant={action === 'disable' ? 'danger' : 'default'}
              onClick={submitAction}
              loading={busy}
              disabled={code.trim().length < 6}
            >
              {action === 'disable' ? 'Turn off' : 'Get new backup codes'}
            </Button>
            <Button variant="tertiary" onClick={() => { setAction(null); setCode(''); setError(''); }}>Cancel</Button>
          </Flex>
        </Box>
      ) : (
        <Flex gap={2} paddingTop={5}>
          <Button variant="secondary" onClick={() => setAction('recovery')}>New backup codes</Button>
          <Button variant="danger-light" onClick={() => setAction('disable')}>Turn off</Button>
        </Flex>
      )}
    </Card>
  );
}

function TeamOverview() {
  const { get, post } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [users, setUsers] = useState(null);

  const load = useCallback(async () => {
    try {
      const { data } = await get('/two-factor/users');
      setUsers(data.data);
    } catch {
      setUsers(false); // not a super admin
    }
  }, [get]);

  useEffect(() => {
    load();
  }, [load]);

  if (!users) return null;

  const reset = async (u) => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Turn off two-factor login for ${u.name}? Do this only if they lost their phone and backup codes. They can set it up again after signing in.`)) return;
    await post(`/two-factor/users/${u.id}/reset`);
    toggleNotification({ type: 'info', message: `Two-factor login turned off for ${u.name}.` });
    load();
  };

  const on = users.filter((u) => u.enabled).length;
  return (
    <Card>
      <Typography variant="delta" tag="h3">Team</Typography>
      <Box paddingTop={2} paddingBottom={4}>
        <Typography textColor="neutral600">{on} of {users.length} admin users have two-factor login on.</Typography>
      </Box>
      <Table colCount={4} rowCount={users.length + 1}>
        <Thead>
          <Tr>
            <Th><Typography variant="sigma">Name</Typography></Th>
            <Th><Typography variant="sigma">Email</Typography></Th>
            <Th><Typography variant="sigma">Two-factor</Typography></Th>
            <Th><Typography variant="sigma">&nbsp;</Typography></Th>
          </Tr>
        </Thead>
        <Tbody>
          {users.map((u) => (
            <Tr key={u.id}>
              <Td><Typography>{u.name}{u.active ? '' : ' (inactive)'}</Typography></Td>
              <Td><Typography textColor="neutral600">{u.email}</Typography></Td>
              <Td>{u.enabled ? <Badge active>On</Badge> : <Badge>Off</Badge>}</Td>
              <Td>
                {u.enabled && (
                  <Button size="S" variant="danger-light" onClick={() => reset(u)}>Turn off</Button>
                )}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Card>
  );
}

export default function TwoFactorSettingsPage() {
  return (
    <Main>
      <Layouts.Header
        title="Two-factor login"
        subtitle="Protect your admin account with a code from your phone"
      />
      <Layouts.Content>
        <OwnAccount />
        <TeamOverview />
      </Layouts.Content>
    </Main>
  );
}
