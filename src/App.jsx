import { useCallback, useEffect, useRef, useState } from 'react';
import UserPanel from './components/UserPanel.jsx';
import AgentPanel from './components/AgentPanel.jsx';
import Splitter from './components/Splitter.jsx';
import Console from './components/Console.jsx';
import ThemePicker from './components/ThemePicker.jsx';
import GeoGebraApplet from './components/GeoGebraApplet.jsx';
import useToast from './hooks/useToast.js';
import useBus from './hooks/useBus.js';
import useUserPanel from './hooks/useUserPanel.js';
import useAgentPanel from './hooks/useAgentPanel.js';
import * as server from './lib/api.js';
import { applyCommands, getBase64, serial, setBase64 } from './lib/geogebra.js';

const LEARNER_INITIAL = 'S';
const THEME_KEY = 'physical-tutor.theme';

// Paramètres des trois applets (Calculatrice graphique). Seul le panneau apprenant accepte la saisie
// et affiche les erreurs ; celui de l'agent est en lecture seule.
// Le clavier virtuel ne s'ouvre pas tout seul (il masquerait le graphique) : son icône reste disponible.
const USER_APPLET = { showAlgebraInput: true, showKeyboardOnFocus: 'false', errorDialogsActive: true };
// Pas de `enableRightClick: false` : il figerait la poignée de la vue algèbre. Le clic droit est bloqué dans AgentPanel.
const AGENT_APPLET = {
  showAlgebraInput: false,
  enableLabelDrags: false,
  enableUndoRedo: false,
  errorDialogsActive: false,
};
const SANDBOX_APPLET = { width: 800, height: 600, errorDialogsActive: false };

const storage = {
  get: () => {
    try {
      return localStorage.getItem(THEME_KEY);
    } catch {
      return null;
    }
  },
  set: (value) => {
    try {
      localStorage.setItem(THEME_KEY, value);
    } catch {
      // stockage indisponible : on oublie simplement le dernier thème
    }
  },
};

/** « aujourd'hui 11:20 », « hier », « 28 nov. » */
function formatWhen(ts) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(date.toDateString())) / 86_400_000);
  if (days === 0) return `aujourd’hui ${date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'hier';
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

// Console : on peut la réduire jusqu'à son titre et sa zone de saisie ; les panneaux gardent au moins cette hauteur.
const PANELS_MIN_HEIGHT = 160;
const SPLITTER_SIZE = 16;
const CONSOLE_SNAP = 40; // en dessous de minimum + SNAP, la console se replie sur son minimum

const defaultSaveName = (theme) => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${theme}-${pad(d.getDate())}${pad(d.getMonth() + 1)}`;
};

/** Écran principal : deux panneaux GeoGebra, la console, et le bac à sable caché de l'agent. */
export default function App() {
  const [split, setSplit] = useState(50);
  const [toast, notify] = useToast();
  const [themes, setThemes] = useState([]);
  const [theme, setTheme] = useState(null);

  const user = useUserPanel(theme, { onError: notify });
  const agent = useAgentPanel(theme, { onError: notify });

  const mainRef = useRef(null);
  const consoleRef = useRef(null);
  const [consoleSize, setConsoleSize] = useState({ height: null, collapsed: false });

  const sandboxRef = useRef(null);
  const sandboxQueue = useRef(serial());

  // ---- Thèmes ---------------------------------------------------------------

  useEffect(() => {
    server
      .listThemes()
      .then((list) => {
        setThemes(list);
        const remembered = storage.get();
        setTheme(list.includes(remembered) ? remembered : (list[0] ?? null));
      })
      .catch((err) => notify(`Serveur injoignable : ${err.message}`));
  }, [notify]);

  const chooseTheme = (value) => {
    setTheme(value);
    storage.set(value);
  };

  const createTheme = async () => {
    const name = window.prompt('Nom du nouveau thème (par exemple « exponentielle ») :');
    const slug = server.slugify(name);
    if (!slug) return;
    try {
      await server.createTheme(slug);
      setThemes(await server.listThemes());
      chooseTheme(slug);
    } catch (err) {
      notify(err.message);
    }
  };

  // ---- Commandes GeoGebra de l'agent ----------------------------------------

  const runSandbox = useCallback(
    (commands, withUserPanel) =>
      sandboxQueue.current(async () => {
        const sandbox = sandboxRef.current;
        if (!sandbox) throw new Error("Le bac à sable GeoGebra n'est pas encore chargé.");
        if (withUserPanel) {
          if (!user.apiRef.current) throw new Error("Le panneau GeoGebra de l'apprenant n'est pas encore chargé.");
          await setBase64(sandbox, await getBase64(user.apiRef.current));
          sandbox.setErrorDialogsActive?.(false);
        } else {
          sandbox.newConstruction();
        }
        const results = await applyCommands(sandbox, commands);
        sandbox.newConstruction();
        return results;
      }),
    [user.apiRef],
  );

  const onGeogebra = useCallback(
    async (request) => {
      try {
        const results =
          request.target === 'agent' ? await agent.apply(request.commands) : await runSandbox(request.commands, request.withUserPanel);
        await server.postGeogebraResult({ id: request.id, results });
      } catch (err) {
        await server.postGeogebraResult({ id: request.id, error: err.message }).catch(() => {});
      }
    },
    [agent, runSandbox],
  );

  // Un thème créé ailleurs (autre onglet, agent) rejoint le sélecteur ; l'agent peut aussi faire basculer la page.
  const onThemes = useCallback(
    ({ themes: list, switch_to: target }) => {
      setThemes(list);
      if (target && target !== theme) {
        setTheme(target);
        storage.set(target);
        notify(`L'agent est passé au thème « ${target} »`);
      }
    },
    [theme, notify],
  );

  const bus = useBus(theme, { onGeogebra, onPanelUpdate: agent.scheduleReload, onThemes });

  // ---- Actions de l'apprenant ------------------------------------------------

  const send = async (text) => {
    try {
      await user.flushNow(); // l'agent doit lire le panneau tel que l'apprenant le voit
      await server.postMessage(theme, text);
      return true;
    } catch (err) {
      notify(`Message non envoyé : ${err.message}`);
      return false;
    }
  };

  const savePanel = async () => {
    const name = user.file || window.prompt('Nom de la sauvegarde :', defaultSaveName(theme));
    if (!name) return;
    try {
      const saved = await user.save(name);
      notify(`Enregistré : ${saved.id}.json`);
    } catch (err) {
      notify(err.message);
    }
  };

  const openSave = async (save) => {
    try {
      await user.open(save.id);
      notify(save.name);
    } catch (err) {
      notify(err.message);
    }
  };

  const clearPanel = async () => {
    try {
      await user.clear();
      notify('Vidé');
    } catch (err) {
      notify(err.message);
    }
  };

  // ---- Hauteur de la console ------------------------------------------------

  /** Titre + zone de saisie (+ bordures) : la console ne descend jamais en dessous. */
  const consoleMin = () => {
    const el = consoleRef.current;
    if (!el) return 100;
    return el.querySelector('.console__head').offsetHeight + el.querySelector('.composer').offsetHeight + 2;
  };
  const consoleMax = () => (mainRef.current?.getBoundingClientRect().height ?? 600) - SPLITTER_SIZE - PANELS_MIN_HEIGHT;
  const resizeConsole = (height) => {
    const min = consoleMin();
    const collapsed = height < min + CONSOLE_SNAP;
    setConsoleSize({ height: collapsed ? min : height, collapsed });
  };

  // Le panneau perd le focus (et non un simple passage d'un élément à l'autre dedans) : sauvegarde immédiate.
  const onUserPanelBlur = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) user.flushQuietly();
  };

  const saves = user.saves.map((s) => ({ id: s.id, name: `${s.id}.json`, when: formatWhen(s.ts) }));

  return (
    <div className="app">
      <header className="app__header">
        <h1>Atelier de modélisation</h1>
        <ThemePicker themes={themes} value={theme} onChange={chooseTheme} onCreate={createTheme} />
      </header>

      <main className="app__main" ref={mainRef}>
        <div className="workspace" style={{ '--split': `${split}%` }}>
          <UserPanel
            file={user.file ? `${user.file}.json` : ''}
            plot={<GeoGebraApplet id="ggbUser" params={USER_APPLET} onReady={user.onReady} />}
            saves={saves}
            onSave={savePanel}
            onPick={openSave}
            onClear={clearPanel}
            onBlur={onUserPanelBlur}
          />
          <Splitter value={split} onChange={setSplit} />
          <AgentPanel
            label={agent.label}
            plot={<GeoGebraApplet id="ggbAgent" params={AGENT_APPLET} onReady={agent.onReady} />}
          />

          <div className="toast-region" role="status">
            {toast && <div className="toast">{toast}</div>}
          </div>
        </div>

        <Splitter
          orientation="horizontal"
          label="Redimensionner la console"
          value={consoleSize.height ?? consoleRef.current?.offsetHeight ?? 260}
          onChange={resizeConsole}
          min={consoleMin}
          max={consoleMax}
        />

        <Console
          ref={consoleRef}
          collapsed={consoleSize.collapsed}
          style={consoleSize.height === null ? undefined : { flex: `0 1 ${consoleSize.height}px` }}
          events={bus.events}
          status={bus.status}
          connected={bus.connected}
          learnerInitial={LEARNER_INITIAL}
          disabled={!theme}
          placeholder={theme ? 'Message' : "Crée d'abord un thème (en haut à droite)"}
          onSend={send}
        />
      </main>

      {/* Bac à sable de l'agent : hors de l'écran, mais avec une vraie taille (GeoGebra s'initialise mal sans). */}
      <div className="ggb-sandbox" aria-hidden="true">
        <GeoGebraApplet
          id="ggbSandbox"
          params={SANDBOX_APPLET}
          onReady={(api) => {
            sandboxRef.current = api;
            api.setErrorDialogsActive?.(false);
          }}
        />
      </div>
    </div>
  );
}
