import { useState } from "react";
import { Link, useLocation } from "react-router-dom";

import { Notice } from "../components/ui/Controls";
import { errorMessage } from "../api/client";
import { auth } from "../api/noc";

const PIN_LENGTH = 6;

export default function ResetPinPage() {
  const { hash, search } = useLocation();
  const token =
    new URLSearchParams(hash.slice(1)).get("jeton") ?? new URLSearchParams(search).get("jeton") ?? "";
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  const mismatch = confirm.length > 0 && confirm !== pin;
  const ready =
    token &&
    /^\d{6}$/.test(pin) &&
    pin === confirm;

  const submit = async (event) => {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    setError(null);
    try {
      await auth.confirmPinReset(token, pin);
      setDone(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="light min-h-full flex items-center justify-center p-4" style={{ background: "#f4f7fb" }}>
      <div className="panel w-full" style={{ maxWidth: 400, padding: 24 }}>
        <img src="/images.png" alt="ANPTIC" style={{ height: 44, margin: "0 auto 12px", display: "block" }} />
        <h1 className="text-[16px] font-semibold mb-1" style={{ color: "var(--ink)" }}>
          Nouveau code PIN
        </h1>

        {!token ? (
          <>
            <Notice tone="error">Lien incomplet. Ouvrez le lien reçu par courriel.</Notice>
            <Link to="/mot-de-passe-oublie?mode=pin" className="btn btn-primary w-full mt-3">
              Demander un nouveau lien
            </Link>
          </>
        ) : done ? (
          <>
            <Notice tone="success">
              Code PIN changé. Par sécurité, toutes vos sessions ouvertes ont été fermées.
            </Notice>
            <Link to="/connexion?mode=pin" className="btn btn-primary w-full mt-3">
              Se connecter avec un code PIN
            </Link>
          </>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-3 mt-2">
            {error && <Notice tone="error">{error}</Notice>}
            <label className="block">
              <span className="field-label">Nouveau code PIN</span>
              <input
                id="new-pin"
                className="input w-full"
                type="password"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={PIN_LENGTH}
                autoComplete="new-password"
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, PIN_LENGTH))}
                aria-describedby="pin-help"
              />
              <span id="pin-help" className="block text-[12px] mt-1" style={{ color: "var(--ink-3)" }}>
                Le code doit contenir exactement 6 chiffres.
              </span>
            </label>
            <label className="block">
              <span className="field-label">Confirmer le code PIN</span>
              <input
                id="confirm-pin"
                className="input w-full"
                type="password"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={PIN_LENGTH}
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value.replace(/\D/g, "").slice(0, PIN_LENGTH))}
                aria-invalid={mismatch}
              />
              {mismatch && (
                <span className="block text-[12px] mt-1" style={{ color: "var(--sev-critical)" }}>
                  Les deux saisies diffèrent.
                </span>
              )}
            </label>
            <button type="submit" className="btn btn-primary w-full" disabled={!ready || pending}>
              {pending ? "Enregistrement…" : "Enregistrer le code PIN"}
            </button>
            <Link
              to="/mot-de-passe-oublie?mode=pin"
              className="text-[12px] text-center"
              style={{ color: "var(--accent-ink)" }}
            >
              Demander un nouveau lien
            </Link>
            <Link to="/connexion?mode=pin" className="text-[12px] text-center" style={{ color: "var(--accent-ink)" }}>
              Retour à la connexion
            </Link>
          </form>
        )}
      </div>
    </div>
  );
}
