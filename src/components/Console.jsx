import { useEffect, useRef, useState } from 'react';
import MathText from './MathText.jsx';

const KIND_LABELS = { exercise: 'Exercice', hint: 'Indice', check: 'Vérification' };

const TOOL_LABELS = {
  read_user_panel: 'lit ton panneau',
  test_geogebra: 'essaie ses commandes',
  set_agent_panel: 'trace dans son panneau',
  list_saves: 'cherche une sauvegarde',
  restore_agent_panel: 'recharge une sauvegarde',
  read_profile: 'relit ton profil',
  update_profile: 'met à jour ton profil',
  read_history: "relit l'historique",
  post_message: 'écrit',
  end_session: "clôt l'exercice",
};

function statusText(status, connected) {
  if (!connected) return 'Connexion au serveur…';
  if (status.state === 'thinking') return "L'agent réfléchit…";
  if (status.state === 'writing') return "L'agent écrit…";
  if (status.state === 'tool') return `L'agent ${TOOL_LABELS[status.tool] ?? 'travaille'}…`;
  return '';
}

function Message({ from, type, text, learnerInitial }) {
  const agent = from === 'agent';
  const kind = KIND_LABELS[type];
  return (
    <div className={`msg msg--${agent ? 'agent' : 'user'}${kind ? ` msg--${type}` : ''}`}>
      <span className="avatar">{agent ? 'IA' : learnerInitial}</span>
      <div className="msg__body">
        {kind && <span className="msg__kind">{kind}</span>}
        {/* Seuls les messages de l'agent passent par Markdown et KaTeX : l'apprenant n'écrit pas de LaTeX. */}
        {agent ? <MathText text={text} /> : <span className="prose">{text}</span>}
      </div>
    </div>
  );
}

function Entry({ event, learnerInitial }) {
  switch (event.type) {
    case 'session_end':
      return <div className="log-sep">{event.theme_change ? `Fin de l'exercice · passage au thème « ${event.theme_change} »` : "Fin de l'exercice"}</div>;
    case 'panel_update':
      return <div className="log-note log-note--agent">Panneau de l'agent mis à jour{event.text ? ` : ${event.text}` : ''}</div>;
    case 'error':
      return <div className="log-note log-note--error">{event.text}</div>;
    case 'thought':
      return (
        <details className="thought">
          <summary>Réflexion de l'agent</summary>
          <MathText text={event.text} />
        </details>
      );
    default:
      return <Message {...event} learnerInitial={learnerInitial} />;
  }
}

/** Console de discussion : fil des messages et zone de saisie. Entrée envoie, Maj+Entrée va à la ligne. */
export default function Console({ ref, events, status, connected, learnerInitial, disabled, placeholder, collapsed, style, onSend }) {
  const [draft, setDraft] = useState('');
  const logRef = useRef(null);
  const busy = connected && status.state !== 'idle';
  const statusLine = statusText(status, connected);

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [events, statusLine]);

  const submit = async (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || disabled) return;
    setDraft('');
    const sent = await onSend(text);
    if (sent === false) setDraft(text);
  };

  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.currentTarget.form.requestSubmit();
  };

  return (
    <section
      ref={ref}
      className={`card console${collapsed ? ' is-collapsed' : ''}`}
      style={style}
      aria-label="Console de discussion avec l'agent"
    >
      <div className="console__head">
        <h2>Console</h2>
        <span className="console__status" aria-live="polite">
          {statusLine}
          <span className={`dot${busy ? ' is-busy' : ''}${connected ? '' : ' is-offline'}`} aria-hidden="true" />
        </span>
      </div>

      <div className="console__log" ref={logRef} role="log">
        {events.map((event) => (
          <Entry key={event.id} event={event} learnerInitial={learnerInitial} />
        ))}
      </div>

      <form className="composer" onSubmit={submit}>
        <label htmlFor="message" className="sr-only">
          Message à l'agent
        </label>
        <textarea
          id="message"
          rows={1}
          placeholder={placeholder ?? 'Message'}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="btn-primary" disabled={disabled}>
          Envoyer
        </button>
      </form>
    </section>
  );
}
