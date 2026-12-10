const setup = window.connectorSetup;
const get = (id) => document.getElementById(id);
const pairButton = get('pair');
const status = get('status');
const peerForm = get('peer');
const pinButton = get('pin');
const localStart = get('local-start');
const localRead = get('local-read');
const localConfirm = get('local-confirm');
const localCancel = get('local-cancel');
const message = get('message');
const statusText = {
  booting: 'Загрузка настроек…',
  unpaired: 'Коннектор ещё не привязан к аккаунту.',
  pairing: 'Ожидаем подтверждения в Bullshift.',
  'saving-pair': 'Сохраняем привязку к аккаунту…',
  pin: 'Аккаунт привязан. Подтвердите сертификат Desktop.',
  connecting: 'Подключаемся к ретранслятору…',
  waiting: 'Ретранслятор доступен. Ожидаем запрос из Bullshift Desktop.',
  offline: 'Ретранслятор недоступен. Повторяем подключение…',
  'transport-error': 'Не удалось запустить соединение с ретранслятором.',
  'auth-expired': 'Срок действия привязки истёк или доступ был отозван. Привяжите коннектор и снова подтвердите связь с Desktop.',
  'profile-error': 'Не удалось открыть локальные настройки. Разблокируйте системное хранилище ключей и перезапустите приложение.',
};
let state;
let editing = false;
let expiryTimer;

function showCountdown(pairCode) {
  clearTimeout(expiryTimer);
  const label = get('expiry');
  if (!pairCode) {
    label.textContent = '';
    return;
  }
  const remaining = Date.parse(pairCode.expiresAt) - Date.now();
  if (remaining <= 0) {
    label.textContent = 'Срок действия кода истёк.';
    get('pair-code').textContent = '';
    return;
  }
  const seconds = Math.ceil(remaining / 1000);
  const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  label.textContent = 'Код действует ещё ' + time;
  expiryTimer = setTimeout(() => showCountdown(pairCode), remaining - (seconds - 1) * 1000);
}

function showMessage(text) {
  message.textContent = text || '';
  message.hidden = !text;
}

function render(next) {
  if (state && next.revision < state.revision) return;
  const phaseChanged = state?.phase !== next.phase;
  const certificateChanged = state?.certificate !== next.certificate;
  const messageChanged = state?.message !== next.message;
  state = next;
  const { phase, pairCode, pinned } = state;
  if (phaseChanged && phase === 'auth-expired') {
    editing = false;
    peerForm.reset();
    get('advanced').open = false;
  }
  const pairing = phase === 'pairing';
  const canPair = phase === 'unpaired' || phase === 'auth-expired';
  const trustAvailable = state.paired && !canPair && !pairing && phase !== 'saving-pair';
  status.parentElement.dataset.phase = phase;
  if (phaseChanged) status.textContent = statusText[phase];
  get('retry').hidden = phase !== 'transport-error';
  get('account').hidden = !(canPair || pairing || phase === 'saving-pair');
  pairButton.hidden = !canPair;
  pairButton.textContent = phase === 'auth-expired' ? 'Создать новый код' : 'Создать код';
  get('cancel-pair').hidden = !pairing;
  get('challenge').hidden = !pairCode;
  get('pair-code').textContent = pairCode?.code || '';
  showCountdown(pairCode);
  get('trust').hidden = !trustAvailable;
  get('gmail').hidden = !(trustAvailable && pinned) && !state.gmailConnected;
  get('gmail-status').textContent = state.gmailBusy ? 'Выполняется запрос к Google…' :
    !state.gmailConfigured ? 'В этой сборке не настроено приложение Google для приватного поиска.' :
    state.gmailReconnect ? 'Чтобы продолжить поиск, снова разрешите доступ в Google.' :
    state.gmailConnected ? 'Gmail подключён. Можно искать письма в связанном Desktop.' :
    'Разрешите коннектору читать Gmail. Desktop получит даты, темы писем и имена вложений.';
  get('gmail-connect').hidden = !state.gmailConfigured || !trustAvailable || !pinned ||
    state.gmailBusy || (state.gmailConnected && !state.gmailReconnect);
  get('gmail-cancel').hidden = !state.gmailBusy || !state.gmailAuthorizing;
  get('gmail-disconnect').hidden = !state.gmailConnected || state.gmailBusy;
  get('local-intro').hidden = Boolean(state.localStep);
  localStart.hidden = Boolean(state.localStep);
  localStart.textContent = pinned ? 'Повторить локальный обмен' : 'Связать с Desktop на этом компьютере';
  get('local-flow').hidden = !state.localStep;
  get('local-review').hidden = state.localStep !== 'review';
  get('local-code').textContent = state.comparison || '';
  localRead.hidden = state.localStep === 'review';
  localConfirm.hidden = state.localStep !== 'review';
  get('replace').hidden = !pinned || editing;
  get('cancel-peer').hidden = !pinned;
  peerForm.hidden = pinned && !editing;
  if (certificateChanged) {
    get('local-certificate').value = state.certificate || '';
    get('local-fingerprint').value = state.fingerprint || '';
  }
  if (phaseChanged || messageChanged) showMessage(state.message);
}

async function perform(run) {
  try {
    return await run();
  } catch {
    showMessage('Не удалось выполнить действие. Повторите попытку.');
  }
}

pairButton.addEventListener('click', async () => {
  pairButton.disabled = true;
  await perform(setup.pair);
  pairButton.disabled = false;
});
get('cancel-pair').addEventListener('click', () => perform(setup.cancelPair));
get('gmail-connect').addEventListener('click', () => perform(setup.connectGmail));
get('gmail-cancel').addEventListener('click', () => perform(setup.cancelGmail));
get('gmail-disconnect').addEventListener('click', () => perform(setup.disconnectGmail));
get('retry').addEventListener('click', () => perform(setup.retry));
for (const [button, run, focus] of [
  [localStart, setup.publishLocal, localRead],
  [localRead, setup.readLocal, localConfirm],
  [localConfirm, setup.confirmLocal, localStart],
  [localCancel, setup.cancelLocal, localStart],
]) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    await perform(run);
    button.disabled = false;
    if (!focus.hidden) focus.focus();
  });
}
get('replace').addEventListener('click', () => {
  editing = true;
  render(state);
  get('peer-certificate').focus();
});
get('cancel-peer').addEventListener('click', () => {
  editing = false;
  peerForm.reset();
  render(state);
  showMessage('');
  get('replace').focus();
});
peerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  pinButton.disabled = true;
  get('cancel-peer').disabled = true;
  const saved = await perform(() => setup.pin(get('peer-certificate').value, get('peer-fingerprint').value));
  if (saved) {
    editing = false;
    peerForm.reset();
    render(state);
    get('replace').focus();
  }
  pinButton.disabled = false;
  get('cancel-peer').disabled = false;
});
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    if (await perform(() => setup.copy(button.dataset.copy))) showMessage('Скопировано в буфер обмена.');
  });
}

setup.onState(render);
void perform(async () => render(await setup.state()));
