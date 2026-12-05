const NEW = '__new__';

/** Choix du thème en cours, ou création d'un nouveau. */
export default function ThemePicker({ themes, value, onChange, onCreate }) {
  return (
    <label className="theme-picker">
      <span>Thème</span>
      <select
        value={value ?? ''}
        onChange={(e) => (e.target.value === NEW ? onCreate() : onChange(e.target.value))}
      >
        {!value && (
          <option value="" disabled>
            Choisir…
          </option>
        )}
        {themes.map((theme) => (
          <option key={theme} value={theme}>
            {theme}
          </option>
        ))}
        <option value={NEW}>+ Nouveau thème…</option>
      </select>
    </label>
  );
}
