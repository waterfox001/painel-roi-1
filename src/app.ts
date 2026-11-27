import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';

interface MonthlyRecord {
  month: string;
  investment: number;
  sales: number;
  ticket: number;
  cost: number;
  baseline: number | null;
  interactions: number | null;
  routes: number | null;
  calls: number | null;
  messages: number | null;
}

interface ClientData {
  id: string;
  person: string;
  company: string;
  records: MonthlyRecord[];
}

interface AppData {
  clients: ClientData[];
  logo: string;
}

const by = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const profile = by<HTMLFormElement>('profile');
const period = by<HTMLFormElement>('period');
const client = by<HTMLSelectElement>('client');
const authBtn = by<HTMLButtonElement>('authBtn');
const signInCta = by<HTMLButtonElement>('signInCta');

const storageKey = 'painel-roi-v1';
const keys = [
  'investment',
  'sales',
  'ticket',
  'cost',
  'baseline',
  'interactions',
  'routes',
  'calls',
  'messages',
] as const;
const optional = keys.slice(4);

let data: AppData = { clients: [], logo: '' };
let selected = '';
let currentUser: User | null = null;
let hasBrandDoc = false;
let isBusy = false;

let unsubBrand: Unsubscribe | null = null;
let unsubClients: Unsubscribe | null = null;
const recordUnsubs = new Map<string, Unsubscribe>();
const recordsByClient = new Map<string, MonthlyRecord[]>();
let clientProfiles: Array<{ id: string; person: string; company: string }> = [];

const money = (n: number): string =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const pct = (n: number): string =>
  n.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%';

const monthName = (m: string): string =>
  new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(m + '-01T00:00:00Z'));

const current = (): ClientData | undefined =>
  data.clients.find((c) => c.id === selected);

const status = (msg: string): void => {
  by<HTMLElement>('status').textContent = msg;
};

const logoOk = (s: unknown): s is string =>
  typeof s === 'string' &&
  (s === '' ||
    /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(s)) &&
  s.length <= 950000;

const legacyLogoOk = (s: unknown): s is string =>
  typeof s === 'string' &&
  (s === '' ||
    /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(s)) &&
  s.length < 1400000;

const isValidDocId = (id: unknown): id is string =>
  typeof id === 'string' &&
  id.length >= 1 &&
  id.length <= 128 &&
  /^[a-zA-Z0-9_-]+$/.test(id);

const normalizeText = (value: string): string =>
  value.trim().replace(/\s+/g, ' ');

const clientKey = (company: string, person: string): string =>
  `${normalizeText(company).toLowerCase()}::${normalizeText(person).toLowerCase()}`;

function calculate(r: MonthlyRecord) {
  const revenue = r.sales * r.ticket;
  const margin = r.sales * (r.ticket - r.cost);
  const net = margin - r.investment;
  const incremental =
    r.baseline === null
      ? null
      : (((r.sales - r.baseline) * (r.ticket - r.cost) - r.investment) /
          r.investment) *
        100;
  return { revenue, margin, net, roi: (net / r.investment) * 100, incremental };
}

function valid(r: unknown): r is MonthlyRecord {
  if (!r || typeof r !== 'object') return false;
  const rec = r as Record<string, unknown>;
  if (
    typeof rec.month !== 'string' ||
    !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(rec.month)
  ) {
    return false;
  }
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const val = rec[k];
    if ((optional as readonly string[]).includes(k) && val === null) {
      continue;
    }
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1e9) {
      return false;
    }
    if ([1, 4, 5, 6, 7, 8].includes(i) && !Number.isInteger(val)) {
      return false;
    }
  }
  return typeof rec.investment === 'number' && rec.investment > 0;
}

function readRecord(): MonthlyRecord | null {
  const fields = new FormData(period);
  const r: Record<string, unknown> = { month: fields.get('month') };
  for (const key of keys) {
    const raw = fields.get(key);
    r[key] = raw === '' || raw === null ? null : Number(raw);
  }
  return valid(r) ? r : null;
}

function metric(label: string, value: string, color: string): string {
  return (
    '<div class="card" style="--accent:' +
    color +
    '">' +
    label +
    '<strong>' +
    value +
    '</strong></div>'
  );
}

function bar(
  label: string,
  value: number,
  scale: number,
  color: string,
  formatted: string
): string {
  return (
    '<div class="barrow"><div class="barlabel"><span>' +
    label +
    '</span><strong>' +
    formatted +
    '</strong></div><div class="track" aria-hidden="true"><div class="fill" style="width:' +
    (Math.abs(value) / scale) * 100 +
    '%;background:' +
    color +
    '"></div></div></div>'
  );
}

function result(r: MonthlyRecord): string {
  const c = calculate(r);
  const scale = Math.max(1, r.investment, Math.abs(c.margin));
  const signals: Array<[string, number]> = (
    [
      ['Interações', r.interactions],
      ['Rotas', r.routes],
      ['Chamadas', r.calls],
      ['Mensagens', r.messages],
    ] as Array<[string, number | null]>
  ).filter((pair): pair is [string, number] => pair[1] !== null);

  return (
    '<div class="metrics">' +
    metric('ROI do canal', pct(c.roi), c.roi < 0 ? '#ea4335' : '#34a853') +
    metric('Receita estimada', money(c.revenue), '#4285f4') +
    metric(
      'Saldo após investimento',
      money(c.net),
      c.net < 0 ? '#ea4335' : '#fbbc05'
    ) +
    '</div>' +
    bar(
      'Investimento',
      r.investment,
      scale,
      '#4285f4',
      money(r.investment)
    ) +
    bar(
      'Margem antes do investimento',
      c.margin,
      scale,
      c.margin < 0 ? '#ea4335' : '#34a853',
      money(c.margin)
    ) +
    '<p><small>ROI = (margem dos atendimentos − investimento) ÷ investimento × 100.</small></p>' +
    (c.incremental === null
      ? '<p><small>Informe a média anterior para estimar o ROI dos atendimentos adicionais.</small></p>'
      : '<p><strong>ROI incremental estimado: ' +
        pct(c.incremental) +
        '</strong><small>Usa a diferença de atendimentos em relação à base informada e a margem média atual. A comparação não comprova causalidade.</small></p>') +
    (signals.length
      ? '<p><small>Sinais de interesse: ' +
        signals.map(([l, v]) => l + ' ' + v).join(' · ') +
        '</small></p>'
      : '')
  );
}

function showResult(): void {
  const r = readRecord();
  by<HTMLElement>('result').innerHTML = r ? result(r) : '';
  by<HTMLElement>('hint').hidden = !!r;
  by<HTMLButtonElement>('pdf').disabled = !currentUser || !(r && current());
}

function loadPeriod(r?: MonthlyRecord): void {
  period.reset();
  if (r) {
    for (const k of ['month', ...keys] as const) {
      const el = period.elements.namedItem(k) as HTMLInputElement | null;
      if (el) el.value = r[k] === null ? '' : String(r[k]);
    }
  }
  showResult();
}

function showHistory(): void {
  const records = [...(current()?.records || [])].sort((a, b) =>
    b.month.localeCompare(a.month)
  );
  const scale = Math.max(1, ...records.map((r) => Math.abs(calculate(r).roi)));
  by<HTMLElement>('trend').innerHTML = records
    .slice(0, 6)
    .reverse()
    .map((r) => {
      const roi = calculate(r).roi;
      return bar(
        monthName(r.month),
        roi,
        scale,
        roi < 0 ? '#ea4335' : '#34a853',
        pct(roi)
      );
    })
    .join('');

  by<HTMLElement>('history').innerHTML = records.length
    ? '<table><thead><tr><th>Mês</th><th>ROI</th><th>Saldo</th><th>Ação</th></tr></thead><tbody>' +
      records
        .map(
          (r) =>
            '<tr><td>' +
            monthName(r.month) +
            '</td><td>' +
            pct(calculate(r).roi) +
            '</td><td>' +
            money(calculate(r).net) +
            '</td><td><button type="button" data-month="' +
            r.month +
            '">Abrir</button></td></tr>'
        )
        .join('') +
      '</tbody></table>'
    : '<p>Nenhum mês salvo para este cliente.</p>';
}

function updateControlsAvailability(): void {
  const signedIn = Boolean(currentUser && currentUser.emailVerified);
  const disabled = !signedIn || isBusy;

  authBtn.disabled = isBusy;
  authBtn.textContent = signedIn ? 'Sair' : 'Entrar com Google';
  authBtn.title = signedIn && currentUser?.email ? `Conectado como ${currentUser.email}` : '';
  signInCta.hidden = signedIn;
  signInCta.disabled = isBusy;

  client.disabled = disabled;
  by<HTMLButtonElement>('newClient').disabled = disabled;
  by<HTMLButtonElement>('logo').disabled = disabled;
  by<HTMLButtonElement>('removeLogo').disabled = disabled || !data.logo;
  by<HTMLButtonElement>('backup').disabled = !signedIn || isBusy;
  by<HTMLButtonElement>('restore').disabled = disabled;
  by<HTMLButtonElement>('clear').disabled = disabled;

  for (const el of Array.from(profile.elements)) {
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLButtonElement
    ) {
      el.disabled = disabled;
    }
  }
  for (const el of Array.from(period.elements)) {
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLButtonElement
    ) {
      el.disabled = disabled;
    }
  }
}

function render(): void {
  client.replaceChildren(
    new Option('Selecione ou cadastre', ''),
    ...data.clients.map((c) => new Option(c.company + ' · ' + c.person, c.id))
  );
  client.value = selected;
  const brandImg = by<HTMLImageElement>('brand');
  brandImg.hidden = !data.logo;
  if (data.logo) brandImg.src = data.logo;
  else brandImg.removeAttribute('src');
  updateControlsAvailability();
  showHistory();
  showResult();
}

function openClient(id: string): void {
  selected = id;
  profile.reset();
  const c = current();
  if (c) {
    (profile.elements.namedItem('person') as HTMLInputElement).value = c.person;
    (profile.elements.namedItem('company') as HTMLInputElement).value = c.company;
  }
  loadPeriod(
    c?.records.slice().sort((a, b) => b.month.localeCompare(a.month))[0]
  );
  render();
}

function rebuildClientsState(autoSelectIfEmpty = false): void {
  data.clients = clientProfiles
    .map((cp) => ({
      id: cp.id,
      person: cp.person,
      company: cp.company,
      records: recordsByClient.get(cp.id) || [],
    }))
    .sort((a, b) =>
      (a.company + ' ' + a.person).localeCompare(b.company + ' ' + b.person, 'pt-BR')
    );

  if (selected && !data.clients.some((c) => c.id === selected)) {
    selected = '';
    profile.reset();
    loadPeriod();
  } else if (!selected && autoSelectIfEmpty && data.clients.length > 0) {
    openClient(data.clients[0].id);
    return;
  } else if (selected) {
    const c = current();
    if (c) {
      const personInput = profile.elements.namedItem('person') as HTMLInputElement;
      const companyInput = profile.elements.namedItem('company') as HTMLInputElement;
      if (document.activeElement !== personInput && document.activeElement !== companyInput) {
        personInput.value = c.person;
        companyInput.value = c.company;
      }
    }
  }
  render();
}

function clearSubscriptions(): void {
  if (unsubBrand) {
    unsubBrand();
    unsubBrand = null;
  }
  if (unsubClients) {
    unsubClients();
    unsubClients = null;
  }
  for (const unsub of recordUnsubs.values()) {
    unsub();
  }
  recordUnsubs.clear();
  recordsByClient.clear();
  clientProfiles = [];
  hasBrandDoc = false;
}

async function ensureUserAccount(uid: string): Promise<void> {
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

async function optimizeLogoForCloud(dataUrl: string): Promise<string> {
  if (logoOk(dataUrl) && dataUrl.length <= 750000) {
    return dataUrl;
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxW = 800;
      const maxH = 400;
      const scale = Math.min(1, maxW / (img.naturalWidth || 1), maxH / (img.naturalHeight || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const mime = dataUrl.startsWith('data:image/png') ? 'image/png' : 'image/webp';
      let out = canvas.toDataURL(mime, 0.9);
      if (out.length > 900000) {
        out = canvas.toDataURL('image/webp', 0.82);
      }
      if (out.length > 900000) {
        out = canvas.toDataURL('image/jpeg', 0.78);
      }
      if (!logoOk(out)) {
        reject(new Error('Optimized logo exceeds allowed limits'));
        return;
      }
      resolve(out);
    };
    img.onerror = () => reject(new Error('Failed to decode logo image'));
    img.src = dataUrl;
  });
}

async function commitBatchedOperations(
  ops: Array<(batch: ReturnType<typeof writeBatch>) => void>,
  pathContext: string
): Promise<void> {
  const chunkSize = 400;
  for (let i = 0; i < ops.length; i += chunkSize) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + chunkSize);
    for (const applyOp of slice) {
      applyOp(batch);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, pathContext);
    }
  }
}

async function migrateLocalStorageIfNeeded(uid: string): Promise<boolean> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(storageKey);
  } catch {
    return false;
  }
  if (!raw) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }

  if (!parsed || typeof parsed !== 'object') return false;
  const candidate = parsed as { clients?: unknown; logo?: unknown };
  const localClients = Array.isArray(candidate.clients) ? candidate.clients : [];
  const localLogo = legacyLogoOk(candidate.logo) ? candidate.logo : '';

  if (localClients.length === 0 && !localLogo) {
    return false;
  }

  // Fetch existing cloud clients & brand so migration never duplicates or overwrites cloud data
  const cloudClientsPath = `users/${uid}/clients`;
  let existingSnap;
  try {
    existingSnap = await getDocs(
      query(collection(db, 'users', uid, 'clients'), where('ownerId', '==', uid))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, cloudClientsPath);
  }

  const existingById = new Map<string, { person: string; company: string }>();
  const existingByKey = new Map<string, string>();
  existingSnap.forEach((docSnap) => {
    const d = docSnap.data();
    if (typeof d.person === 'string' && typeof d.company === 'string') {
      existingById.set(docSnap.id, { person: d.person, company: d.company });
      existingByKey.set(clientKey(d.company, d.person), docSnap.id);
    }
  });

  const existingMonthsByClient = new Map<string, Set<string>>();
  for (const cid of existingById.keys()) {
    try {
      const recSnap = await getDocs(
        query(
          collection(db, 'users', uid, 'clients', cid, 'records'),
          where('ownerId', '==', uid)
        )
      );
      const months = new Set<string>();
      recSnap.forEach((r) => months.add(r.id));
      existingMonthsByClient.set(cid, months);
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.LIST,
        `users/${uid}/clients/${cid}/records`
      );
    }
  }

  let existingLogo = '';
  try {
    const brandSnap = await getDoc(doc(db, 'users', uid, 'settings', 'brand'));
    if (brandSnap.exists()) {
      const bData = brandSnap.data();
      if (typeof bData.logo === 'string') existingLogo = bData.logo;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}/settings/brand`);
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  for (const item of localClients) {
    if (!item || typeof item !== 'object') continue;
    const lc = item as Record<string, unknown>;
    if (typeof lc.person !== 'string' || typeof lc.company !== 'string') continue;
    const person = normalizeText(lc.person).slice(0, 100);
    const company = normalizeText(lc.company).slice(0, 100);
    if (!person || !company) continue;

    const key = clientKey(company, person);
    let targetId =
      existingByKey.get(key) ||
      (isValidDocId(lc.id) && existingById.has(lc.id) ? lc.id : '');

    if (!targetId) {
      targetId = isValidDocId(lc.id) ? lc.id : crypto.randomUUID();
      existingByKey.set(key, targetId);
      existingById.set(targetId, { person, company });
      existingMonthsByClient.set(targetId, new Set<string>());
      const cRef = doc(db, 'users', uid, 'clients', targetId);
      ops.push((batch) => {
        batch.set(cRef, {
          ownerId: uid,
          person,
          company,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    }

    const knownMonths = existingMonthsByClient.get(targetId) || new Set<string>();
    const rawRecords = Array.isArray(lc.records) ? lc.records : [];
    for (const rawRec of rawRecords) {
      if (!valid(rawRec)) continue;
      if (knownMonths.has(rawRec.month)) continue;
      knownMonths.add(rawRec.month);
      const rRef = doc(db, 'users', uid, 'clients', targetId, 'records', rawRec.month);
      ops.push((batch) => {
        batch.set(rRef, {
          ownerId: uid,
          clientId: targetId,
          month: rawRec.month,
          investment: rawRec.investment,
          sales: rawRec.sales,
          ticket: rawRec.ticket,
          cost: rawRec.cost,
          baseline: rawRec.baseline,
          interactions: rawRec.interactions,
          routes: rawRec.routes,
          calls: rawRec.calls,
          messages: rawRec.messages,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    }
  }

  if (!existingLogo && localLogo) {
    try {
      const optimized = await optimizeLogoForCloud(localLogo);
      const bRef = doc(db, 'users', uid, 'settings', 'brand');
      ops.push((batch) => {
        batch.set(bRef, {
          ownerId: uid,
          logo: optimized,
          updatedAt: serverTimestamp(),
        });
      });
    } catch {
      // Skip invalid local logo if it cannot be decoded
    }
  }

  if (ops.length > 0) {
    await commitBatchedOperations(ops, `users/${uid}`);
  }

  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage removal errors
  }

  return ops.length > 0;
}

function attachUserListeners(uid: string): void {
  clearSubscriptions();

  const brandPath = `users/${uid}/settings/brand`;
  unsubBrand = onSnapshot(
    doc(db, 'users', uid, 'settings', 'brand'),
    (snap) => {
      hasBrandDoc = snap.exists();
      if (snap.exists()) {
        const d = snap.data();
        data.logo = logoOk(d.logo) ? d.logo : '';
      } else {
        data.logo = '';
      }
      render();
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, brandPath);
    }
  );

  const clientsPath = `users/${uid}/clients`;
  let isFirstClientsSnap = true;
  unsubClients = onSnapshot(
    query(collection(db, 'users', uid, 'clients'), where('ownerId', '==', uid)),
    (snapshot) => {
      const nextProfiles: Array<{ id: string; person: string; company: string }> = [];
      const activeIds = new Set<string>();

      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (typeof d.person === 'string' && typeof d.company === 'string') {
          nextProfiles.push({
            id: docSnap.id,
            person: d.person,
            company: d.company,
          });
          activeIds.add(docSnap.id);
        }
      });

      // Unsubscribe removed clients
      for (const [cid, unsub] of recordUnsubs.entries()) {
        if (!activeIds.has(cid)) {
          unsub();
          recordUnsubs.delete(cid);
          recordsByClient.delete(cid);
        }
      }

      // Subscribe records for newly discovered clients
      for (const cp of nextProfiles) {
        if (!recordUnsubs.has(cp.id)) {
          const recPath = `users/${uid}/clients/${cp.id}/records`;
          const unsubRec = onSnapshot(
            query(
              collection(db, 'users', uid, 'clients', cp.id, 'records'),
              where('ownerId', '==', uid)
            ),
            (recSnap) => {
              const list: MonthlyRecord[] = [];
              recSnap.forEach((rDoc) => {
                const rd = rDoc.data();
                const rec: MonthlyRecord = {
                  month: String(rd.month ?? rDoc.id),
                  investment: Number(rd.investment),
                  sales: Number(rd.sales),
                  ticket: Number(rd.ticket),
                  cost: Number(rd.cost),
                  baseline: rd.baseline === null ? null : Number(rd.baseline),
                  interactions:
                    rd.interactions === null ? null : Number(rd.interactions),
                  routes: rd.routes === null ? null : Number(rd.routes),
                  calls: rd.calls === null ? null : Number(rd.calls),
                  messages: rd.messages === null ? null : Number(rd.messages),
                };
                if (valid(rec)) list.push(rec);
              });
              recordsByClient.set(cp.id, list);
              rebuildClientsState(false);

              if (selected === cp.id && list.length > 0 && !readRecord()) {
                const latest = list
                  .slice()
                  .sort((a, b) => b.month.localeCompare(a.month))[0];
                loadPeriod(latest);
              }
            },
            (error) => {
              handleFirestoreError(error, OperationType.LIST, recPath);
            }
          );
          recordUnsubs.set(cp.id, unsubRec);
        }
      }

      clientProfiles = nextProfiles;
      rebuildClientsState(isFirstClientsSnap);
      isFirstClientsSnap = false;
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, clientsPath);
    }
  );
}

async function startGoogleSignIn(): Promise<void> {
  isBusy = true;
  updateControlsAvailability();
  status('Abrindo login com Google...');
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code: string }).code)
        : '';
    if (code === 'auth/popup-closed-by-user') {
      status('Login cancelado.');
    } else if (code === 'auth/popup-blocked') {
      status('O navegador bloqueou a janela de login. Permita pop-ups para continuar.');
    } else {
      console.error('Auth error:', error);
      status('Não foi possível autenticar com o Google. Tente novamente.');
    }
  } finally {
    isBusy = false;
    updateControlsAvailability();
  }
}

authBtn.onclick = async () => {
  if (currentUser) {
    isBusy = true;
    updateControlsAvailability();
    try {
      await signOut(auth);
      status('Sessão encerrada.');
    } catch (error) {
      console.error('Sign out error:', error);
      status('Erro ao sair da conta.');
    } finally {
      isBusy = false;
      updateControlsAvailability();
    }
  } else {
    await startGoogleSignIn();
  }
};

signInCta.onclick = async () => {
  await startGoogleSignIn();
};

profile.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentUser || !currentUser.emailVerified) {
    status('Faça login com sua conta Google antes de salvar.');
    return;
  }

  const person = normalizeText(
    (profile.elements.namedItem('person') as HTMLInputElement).value
  );
  const company = normalizeText(
    (profile.elements.namedItem('company') as HTMLInputElement).value
  );

  if (!person || !company || person.length > 100 || company.length > 100) {
    status('Preencha o nome e a empresa (máximo 100 caracteres).');
    return;
  }

  const existing = data.clients.find((c) => c.id === selected);
  const normalizedKey = clientKey(company, person);
  const duplicate = data.clients.find(
    (c) => clientKey(c.company, c.person) === normalizedKey && c.id !== existing?.id
  );

  if (duplicate) {
    if (!existing) {
      openClient(duplicate.id);
      status('Este cliente já está cadastrado. Exibindo o cadastro existente.');
    } else {
      status('Já existe outro cliente cadastrado com este nome e empresa.');
    }
    return;
  }

  const uid = currentUser.uid;
  const id = existing?.id || crypto.randomUUID();
  const docPath = `users/${uid}/clients/${id}`;
  const clientRef = doc(db, 'users', uid, 'clients', id);

  isBusy = true;
  updateControlsAvailability();
  status('Salvando cadastro na nuvem...');

  try {
    if (existing) {
      await updateDoc(clientRef, {
        person,
        company,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(clientRef, {
        ownerId: uid,
        person,
        company,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    selected = id;
    status('Cadastro salvo na nuvem.');
    render();
  } catch (error) {
    try {
      handleFirestoreError(
        error,
        existing ? OperationType.UPDATE : OperationType.CREATE,
        docPath
      );
    } catch {
      status('Erro ao salvar o cadastro na nuvem. Tente novamente.');
    }
  } finally {
    isBusy = false;
    updateControlsAvailability();
  }
});

period.addEventListener('input', showResult);

period.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentUser || !currentUser.emailVerified) {
    status('Faça login com sua conta Google antes de salvar.');
    return;
  }

  const r = readRecord();
  const c = data.clients.find((item) => item.id === selected);
  if (!c || !r) {
    status(c ? 'Confira os valores do mês.' : 'Salve o cadastro do cliente primeiro.');
    return;
  }

  const exists = c.records.some((item) => item.month === r.month);
  if (exists && !confirm('Atualizar o lançamento de ' + monthName(r.month) + '?')) {
    return;
  }

  const uid = currentUser.uid;
  const recPath = `users/${uid}/clients/${c.id}/records/${r.month}`;
  const recRef = doc(db, 'users', uid, 'clients', c.id, 'records', r.month);

  isBusy = true;
  updateControlsAvailability();
  status('Salvando mês na nuvem...');

  try {
    if (exists) {
      await updateDoc(recRef, {
        investment: r.investment,
        sales: r.sales,
        ticket: r.ticket,
        cost: r.cost,
        baseline: r.baseline,
        interactions: r.interactions,
        routes: r.routes,
        calls: r.calls,
        messages: r.messages,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(recRef, {
        ownerId: uid,
        clientId: c.id,
        month: r.month,
        investment: r.investment,
        sales: r.sales,
        ticket: r.ticket,
        cost: r.cost,
        baseline: r.baseline,
        interactions: r.interactions,
        routes: r.routes,
        calls: r.calls,
        messages: r.messages,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    status('Mês salvo no histórico em nuvem.');
  } catch (error) {
    try {
      handleFirestoreError(
        error,
        exists ? OperationType.UPDATE : OperationType.CREATE,
        recPath
      );
    } catch {
      status('Erro ao salvar o lançamento na nuvem. Nenhum dado foi perdido; tente novamente.');
    }
  } finally {
    isBusy = false;
    updateControlsAvailability();
  }
});

client.onchange = () => openClient(client.value);

by<HTMLButtonElement>('newClient').onclick = () => {
  openClient('');
  (profile.elements.namedItem('person') as HTMLInputElement).focus();
};

by<HTMLButtonElement>('clear').onclick = () => {
  loadPeriod();
  (period.elements.namedItem('month') as HTMLInputElement).focus();
};

by<HTMLElement>('history').onclick = (e) => {
  const target = e.target as HTMLElement | null;
  const m = target?.dataset?.month;
  const cur = current();
  if (m && cur) {
    loadPeriod(cur.records.find((r) => r.month === m));
    period.scrollIntoView({ block: 'nearest' });
  }
};

by<HTMLButtonElement>('logo').onclick = () =>
  by<HTMLInputElement>('logoFile').click();

by<HTMLInputElement>('logoFile').onchange = async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!currentUser || !currentUser.emailVerified) {
    status('Faça login com sua conta Google antes de salvar a logo.');
    return;
  }
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 1000000) {
    status('Use uma imagem PNG, JPEG ou WebP de até 1 MB.');
    return;
  }

  const reader = new FileReader();
  reader.onload = async () => {
    const rawResult = reader.result;
    if (typeof rawResult !== 'string' || !legacyLogoOk(rawResult)) {
      status('Imagem inválida.');
      return;
    }

    const uid = currentUser!.uid;
    const brandPath = `users/${uid}/settings/brand`;
    const brandRef = doc(db, 'users', uid, 'settings', 'brand');

    isBusy = true;
    updateControlsAvailability();
    status('Salvando logomarca na nuvem...');

    try {
      const optimizedLogo = await optimizeLogoForCloud(rawResult);
      if (hasBrandDoc) {
        await updateDoc(brandRef, {
          logo: optimizedLogo,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(brandRef, {
          ownerId: uid,
          logo: optimizedLogo,
          updatedAt: serverTimestamp(),
        });
      }
      data.logo = optimizedLogo;
      hasBrandDoc = true;
      status('Logo salva permanentemente na nuvem.');
      render();
    } catch (error) {
      try {
        handleFirestoreError(
          error,
          hasBrandDoc ? OperationType.UPDATE : OperationType.CREATE,
          brandPath
        );
      } catch {
        status('Não foi possível salvar a logo na nuvem. Tente outra imagem.');
      }
    } finally {
      isBusy = false;
      updateControlsAvailability();
    }
  };
  reader.onerror = () => status('Não foi possível abrir a imagem.');
  reader.readAsDataURL(file);
};

by<HTMLButtonElement>('removeLogo').onclick = async () => {
  if (!currentUser || !currentUser.emailVerified) return;
  const uid = currentUser.uid;
  const brandPath = `users/${uid}/settings/brand`;
  const brandRef = doc(db, 'users', uid, 'settings', 'brand');

  isBusy = true;
  updateControlsAvailability();
  status('Removendo logo da nuvem...');

  try {
    if (hasBrandDoc) {
      await updateDoc(brandRef, {
        logo: '',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(brandRef, {
        ownerId: uid,
        logo: '',
        updatedAt: serverTimestamp(),
      });
    }
    data.logo = '';
    hasBrandDoc = true;
    status('Logo removida.');
    render();
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, brandPath);
    } catch {
      status('Erro ao remover a logo na nuvem.');
    }
  } finally {
    isBusy = false;
    updateControlsAvailability();
  }
};

by<HTMLButtonElement>('backup').onclick = () => {
  const exportPayload: AppData = {
    clients: data.clients.map((c) => ({
      id: c.id,
      person: c.person,
      company: c.company,
      records: c.records,
    })),
    logo: data.logo,
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(exportPayload)], { type: 'application/json' })
  );
  a.download = 'painel-roi-backup.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

by<HTMLButtonElement>('restore').onclick = () =>
  by<HTMLInputElement>('backupFile').click();

by<HTMLInputElement>('backupFile').onchange = async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!currentUser || !currentUser.emailVerified) {
    status('Faça login com sua conta Google antes de importar um backup.');
    return;
  }

  try {
    if (file.size > 5000000) throw new Error('File too large');
    const next = JSON.parse(await file.text()) as {
      logo?: unknown;
      clients?: unknown;
    };

    const validBackup =
      legacyLogoOk(next.logo) &&
      Array.isArray(next.clients) &&
      next.clients.every(
        (c) =>
          c &&
          typeof c === 'object' &&
          typeof (c as Record<string, unknown>).id === 'string' &&
          (c as Record<string, unknown>).id &&
          [
            (c as Record<string, unknown>).person,
            (c as Record<string, unknown>).company,
          ].every(
            (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 100
          ) &&
          Array.isArray((c as Record<string, unknown>).records) &&
          ((c as Record<string, unknown>).records as unknown[]).every(valid) &&
          new Set(
            ((c as Record<string, unknown>).records as MonthlyRecord[]).map(
              (r) => r.month
            )
          ).size ===
            ((c as Record<string, unknown>).records as MonthlyRecord[]).length
      ) &&
      new Set(
        (next.clients as Array<{ id: string }>).map((c) => c.id)
      ).size === next.clients.length;

    if (!validBackup) throw new Error('Invalid backup structure');

    if (!confirm('Substituir os dados salvos na nuvem pelo backup?')) {
      return;
    }

    const uid = currentUser.uid;
    isBusy = true;
    updateControlsAvailability();
    status('Restaurando backup na nuvem...');

    const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

    // Delete existing cloud clients & their records
    for (const existingClient of data.clients) {
      for (const rec of existingClient.records) {
        const rRef = doc(
          db,
          'users',
          uid,
          'clients',
          existingClient.id,
          'records',
          rec.month
        );
        ops.push((batch) => batch.delete(rRef));
      }
      const cRef = doc(db, 'users', uid, 'clients', existingClient.id);
      ops.push((batch) => batch.delete(cRef));
    }

    // Deduplicate clients in backup by normalized (company, person)
    const seenKeys = new Set<string>();
    const rawClients = next.clients as Array<{
      id: string;
      person: string;
      company: string;
      records: MonthlyRecord[];
    }>;

    for (const c of rawClients) {
      const person = normalizeText(c.person).slice(0, 100);
      const company = normalizeText(c.company).slice(0, 100);
      const key = clientKey(company, person);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const cid = isValidDocId(c.id) ? c.id : crypto.randomUUID();
      const cRef = doc(db, 'users', uid, 'clients', cid);
      ops.push((batch) =>
        batch.set(cRef, {
          ownerId: uid,
          person,
          company,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      for (const rec of c.records) {
        const rRef = doc(db, 'users', uid, 'clients', cid, 'records', rec.month);
        ops.push((batch) =>
          batch.set(rRef, {
            ownerId: uid,
            clientId: cid,
            month: rec.month,
            investment: rec.investment,
            sales: rec.sales,
            ticket: rec.ticket,
            cost: rec.cost,
            baseline: rec.baseline,
            interactions: rec.interactions,
            routes: rec.routes,
            calls: rec.calls,
            messages: rec.messages,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
    }

    const optimizedLogo =
      next.logo && typeof next.logo === 'string' && next.logo !== ''
        ? await optimizeLogoForCloud(next.logo)
        : '';
    const brandRef = doc(db, 'users', uid, 'settings', 'brand');
    ops.push((batch) =>
      batch.set(brandRef, {
        ownerId: uid,
        logo: optimizedLogo,
        updatedAt: serverTimestamp(),
      })
    );

    await commitBatchedOperations(ops, `users/${uid}`);
    selected = '';
    profile.reset();
    loadPeriod();
    status('Backup restaurado na nuvem.');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('{')) {
      status('Erro ao salvar o backup na nuvem.');
    } else {
      status('Arquivo de backup inválido.');
    }
  } finally {
    isBusy = false;
    updateControlsAvailability();
  }
};

function downloadReport(r: MonthlyRecord, clientData: ClientData): void {
  const c = calculate(r);
  const image = new Image();
  const create = () => {
    const sheet = document.createElement('canvas');
    sheet.width = 1240;
    sheet.height = 1754;
    const ctx = sheet.getContext('2d');
    if (!ctx) return;

    const box = (x: number, y: number, w: number, h: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    const text = (
      value: string,
      x: number,
      y: number,
      size: number,
      color = '#17253d',
      weight = 500,
      width = 1050
    ) => {
      ctx.fillStyle = color;
      ctx.font = weight + ' ' + size + 'px Arial';
      ctx.fillText(value, x, y, width);
    };

    box(0, 0, 1240, 1754, '#f5f7fb');
    box(0, 0, 1240, 380, '#101d33');
    ['#4285f4', '#34a853', '#fbbc05', '#ea4335'].forEach((color, i) =>
      box(i * 310, 0, 310, 10, color)
    );
    text(
      'RELATÓRIO MENSAL  /  RETORNO DO INVESTIMENTO',
      76,
      102,
      22,
      '#a7c5ff',
      700,
      760
    );
    text(clientData.company, 76, 204, 70, '#ffffff', 700);
    text(clientData.person + '  •  ' + monthName(r.month), 76, 272, 30, '#c9d7ed');

    if (image.naturalWidth) {
      const f = Math.min(190 / image.naturalWidth, 78 / image.naturalHeight);
      box(937, 61, 227, 107, '#fff');
      ctx.drawImage(
        image,
        950,
        74,
        image.naturalWidth * f,
        image.naturalHeight * f
      );
    }

    const tiles: Array<[string, string, string]> = [
      ['ROI DO CANAL', pct(c.roi), c.roi < 0 ? '#c9362b' : '#137743'],
      ['RECEITA ESTIMADA', money(c.revenue), '#245fc2'],
      ['SALDO FINAL', money(c.net), c.net < 0 ? '#c9362b' : '#936000'],
    ];
    tiles.forEach(([label, value, color], i) => {
      const x = 76 + i * 369;
      box(x, 424, 350, 168, '#fff');
      box(x, 424, 350, 7, color);
      text(label, x + 22, 481, 20, color, 700);
      text(value, x + 22, 550, 45, '#17253d', 700, 305);
    });

    box(76, 644, 1088, 360, '#fff');
    text('Investimento e margem', 110, 711, 34, '#17253d', 700);
    const scale = Math.max(r.investment, Math.abs(c.margin), 1);
    (
      [
        ['Investimento', r.investment, '#4285f4'],
        [
          'Margem antes do investimento',
          c.margin,
          c.margin < 0 ? '#ea4335' : '#34a853',
        ],
      ] as Array<[string, number, string]>
    ).forEach(([label, value, color], i) => {
      const y = 778 + i * 101;
      text(label, 110, y, 24);
      text(money(value), 865, y, 24, '#17253d', 700, 255);
      box(110, y + 18, 1008, 20, '#eaf0f7');
      box(110, y + 18, (1008 * Math.abs(value)) / scale, 20, color);
    });

    text('Dados do lançamento', 76, 1090, 34, '#17253d', 700);
    text(
      'Atendimentos pagos: ' +
        r.sales +
        '  •  Ticket médio: ' +
        money(r.ticket),
      76,
      1150,
      26
    );
    text('Custo direto por atendimento: ' + money(r.cost), 76, 1200, 26);

    const signals = (
      [
        ['Interações', r.interactions],
        ['Rotas', r.routes],
        ['Chamadas', r.calls],
        ['Mensagens', r.messages],
      ] as Array<[string, number | null]>
    ).filter((pair): pair is [string, number] => pair[1] !== null);
    if (signals.length) {
      text(
        signals.map(([label, v]) => label + ': ' + v).join('  •  '),
        76,
        1260,
        25,
        '#4d5e75'
      );
    }

    if (c.incremental !== null) {
      text(
        'ROI incremental estimado: ' + pct(c.incremental),
        76,
        1340,
        31,
        '#245fc2',
        700
      );
      text(
        'Base anterior: ' +
          r.baseline +
          ' atendimentos mensais. Estimativa com a margem média atual.',
        76,
        1385,
        23,
        '#4d5e75'
      );
    }

    box(76, 1500, 1088, 2, '#cbd7e7');
    text(
      'ROI = (margem dos atendimentos − investimento) ÷ investimento × 100',
      76,
      1563,
      25,
      '#4d5e75'
    );
    text('Relatório do mês  /  ' + monthName(r.month), 76, 1650, 22, '#4d5e75');

    const jpeg = Uint8Array.from(
      atob(sheet.toDataURL('image/jpeg', 0.94).split(',')[1]),
      (ch) => ch.charCodeAt(0)
    );
    const encode = new TextEncoder();
    const parts: Uint8Array[] = [];
    const offsets: number[] = [0];
    let bytes = 0;

    const add = (value: string | Uint8Array) => {
      const chunk = typeof value === 'string' ? encode.encode(value) : value;
      parts.push(chunk);
      bytes += chunk.length;
    };
    const object = (id: number, ...content: Array<string | Uint8Array>) => {
      offsets[id] = bytes;
      add(id + ' 0 obj\n');
      content.forEach(add);
      add('\nendobj\n');
    };

    add('%PDF-1.4\n');
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    object(
      3,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Report 4 0 R >> >> /Contents 5 0 R >>'
    );
    object(
      4,
      '<< /Type /XObject /Subtype /Image /Width 1240 /Height 1754 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
        jpeg.length +
        ' >>\nstream\n',
      jpeg,
      '\nendstream'
    );
    const drawing = 'q 595 0 0 842 0 0 cm /Report Do Q\n';
    object(
      5,
      '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + 'endstream'
    );
    const xref = bytes;
    add(
      'xref\n0 6\n0000000000 65535 f \n' +
        offsets
          .slice(1)
          .map((n) => String(n).padStart(10, '0') + ' 00000 n \n')
          .join('') +
        'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
        xref +
        '\n%%EOF\n'
    );

    const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download =
      'ROI-' +
      clientData.company.replace(/[^\p{L}\p{N}]+/gu, '-') +
      '-' +
      r.month +
      '.pdf';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    status('PDF gerado.');
  };

  if (data.logo) {
    image.onload = create;
    image.onerror = create;
    image.src = data.logo;
  } else {
    create();
  }
}

by<HTMLButtonElement>('pdf').onclick = () => {
  const record = readRecord();
  const customer = current();
  if (record && customer) downloadReport(record, customer);
};

onAuthStateChanged(auth, async (user) => {
  clearSubscriptions();
  selected = '';
  data = { clients: [], logo: '' };
  profile.reset();
  loadPeriod();

  if (!user) {
    currentUser = null;
    status('Faça login com sua conta Google para salvar e sincronizar seus dados na nuvem.');
    render();
    return;
  }

  if (!user.emailVerified) {
    currentUser = null;
    await signOut(auth);
    status('Sua conta Google precisa ter e-mail verificado para acessar o painel.');
    render();
    return;
  }

  currentUser = user;
  render();
  status('Conectado. Sincronizando dados na nuvem...');

  try {
    await ensureUserAccount(user.uid);
    const migrated = await migrateLocalStorageIfNeeded(user.uid);
    attachUserListeners(user.uid);
    status(
      migrated
        ? 'Dados locais migrados e sincronizados na nuvem.'
        : 'Sincronizado com a nuvem.'
    );
  } catch (error) {
    console.error('Sync init error:', error);
    status('Erro ao conectar ao banco de dados em nuvem.');
  }
});

render();
