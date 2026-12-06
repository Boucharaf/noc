import { useState } from "react";
import { useNavigate } from "react-router-dom";

import Panel from "../components/ui/Panel";
import { Field, Notice } from "../components/ui/Controls";
import { auth } from "../api/noc";
import { errorMessage } from "../api/client";
import { useAuthStore } from "../store/auth";
import { PasswordPanel } from "./AccountPage";

/**
 * Identifiants provisoires : à changer avant tout le reste (A01).
 *
 * Affiché à la place de l'application tant que le compte porte un mot de
 * passe choisi par quelqu'un d'autre. Un compte Chef NOC, à sa création,
 * change en plus son IDENTIFIANT : les deux sont connus de celui qui a créé
 * le compte (script d'installation, autre Chef NOC). Le backend refuse de
 * toute façon les autres routes (dependencies/auth.py).
 */
const MIN_PASSWORD = 12;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;

function FirstLoginPanel({ currentUsername, onChanged }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [username, setUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  const usernameError =
    username.length === 0
      ? null
      : username.length < 3
        ? "3 caractères minimum."
        : !USERNAME_PATTERN.test(username)
          ? "Lettres, chiffres, point, tiret et tiret bas uniquement."
          : username.toLowerCase() === currentUsername?.toLowerCase()
            ? "Choisissez un identifiant différent de l'identifiant provisoire."
            : null;
  const ready =
    currentPassword &&
    username.length >= 3 &&
    !usernameError &&
    newPassword.length >= MIN_PASSWORD &&
    newPassword === confirmation &&
    newPassword !== currentPassword;

  const submit = async (event) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      await auth.firstLogin(currentPassword, username, newPassword);
      onChanged();
    } catch (failure) {
      setError(errorMessage(failure));
      setPending(false);
    }
  };

  return (
    <Panel title="Vos identifiants">
      <form onSubmit={submit} className="space-y-2.5" noValidate>
        {error && <Notice tone="error">{error}</Notice>}
        <Field label="Mot de passe provisoire" required>
          <input
            className="input"
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoComplete="current-password"
          />
        </Field>
        <Field
          label="Nouvel identifiant"
          required
          hint={`Remplace « ${currentUsername} ». 3 à 50 caractères : lettres, chiffres, . _ -`}
          error={usernameError}
        >
          <input
            className="input"
            value={username}
            onChange={(event) => setUsername(event.target.value.trim())}
            autoComplete="username"
            maxLength={50}
          />
        </Field>
        <Field
          label="Nouveau mot de passe"
          required
          hint={`${MIN_PASSWORD} caractères minimum.`}
          error={
            newPassword && newPassword.length < MIN_PASSWORD
              ? `${MIN_PASSWORD} caractères minimum.`
              : newPassword && newPassword === currentPassword
                ? "Doit être différent du mot de passe provisoire."
                : null
          }
        >
          <input
            className="input"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            maxLength={256}
          />
        </Field>
        <Field
          label="Confirmation"
          required
          error={confirmation && confirmation !== newPassword ? "Les deux saisies diffèrent." : null}
        >
          <input
            className="input"
            type="password"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="new-password"
            maxLength={256}
          />
        </Field>
        <p className="text-[12px]" style={{ color: "var(--ink-3)" }}>
          Vous serez déconnecté : reconnectez-vous avec le nouvel identifiant et le nouveau mot
          de passe.
        </p>
        <button type="submit" className="btn btn-sm btn-primary" disabled={pending || !ready}>
          {pending ? "…" : "Enregistrer"}
        </button>
      </form>
    </Panel>
  );
}

export default function ForcePasswordPage() {
  const logout = useAuthStore((s) => s.logout);
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const credentials = Boolean(user?.must_change_username);

  const leave = async (reason = null) => {
    try {
      await auth.logout();
    } catch {
      /* session déjà fermée côté serveur */
    }
    logout(reason);
    navigate("/connexion", { replace: true });
  };

  return (
    <div className="min-h-full flex items-center justify-center p-4">
      <div className="w-full space-y-2.5" style={{ maxWidth: 420 }}>
        <Notice tone="warning">
          {credentials
            ? "Première connexion : votre identifiant et votre mot de passe ont été attribués par un tiers. Choisissez les vôtres pour accéder au NOC."
            : "Votre mot de passe est provisoire. Choisissez le vôtre pour accéder au NOC."}
        </Notice>
        {credentials ? (
          <FirstLoginPanel currentUsername={user?.username} onChanged={() => leave("credentials_changed")} />
        ) : (
          <PasswordPanel onChanged={() => leave("password_changed")} />
        )}
        <button type="button" className="btn btn-sm" onClick={() => leave()}>
          Se déconnecter
        </button>
      </div>
    </div>
  );
}
