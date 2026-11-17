import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useEffect, useId, useRef, useState } from "react";
import { YomniLogo } from "@yomni/ui/yomni-logo";
import { Button, IconButton } from "@yomni/ui/primitives";
import { X } from "@yomni/ui/icons";
import { Tooltip } from "@yomni/ui/tooltip";
import type {
  AccountSession,
  AccountLoginProvider,
} from "@yomni/contracts/user-accounts";
import { useAccountError, useAccountText } from "./account-ui";
import { LoginField } from "./LoginField";
import {
  validateLogin,
  type LoginMode,
  type LoginFieldName,
  type LoginValues,
} from "./login-validation";
import illustration from "./assets/login-doorway-light.webp";
import darkIllustration from "./assets/login-doorway-dark.webp";
import googleLogo from "./assets/google.svg";
import githubLogo from "./assets/github.svg";

export function LoginCard({
  session,
  loadError,
  onAuthenticated,
}: {
  session: AccountSession | undefined;
  loadError: string;
  onAuthenticated: (session: AccountSession) => void;
}) {
  const platform = useApplicationPlatform();
  const { userAccounts } = useApplicationServices();
  const text = useAccountText();
  const accountError = useAccountError();
  const id = useId();
  const [mode, setMode] = useState<LoginMode>("login");
  const [values, setValues] = useState<LoginValues>({
    email: "",
    displayName: "",
    password: "",
    confirmation: "",
    token: "",
  });
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [oauth, setOauth] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const issues = validateLogin(values, mode);
  const waiting = busy || !!session?.user;
  const field = (name: LoginFieldName) => ({
    id: `${id}-${name}`,
    name,
    value: values[name],
    onChange: (value: string) => {
      setValues((previous) => ({ ...previous, [name]: value }));
      setError("");
    },
    error: submitted && issues[name] ? text(issues[name]!) : undefined,
  });
  const switchMode = (next: LoginMode) => {
    setMode(next);
    setError("");
    setMessage("");
    setSubmitted(false);
    setValues((previous) => ({
      ...previous,
      password: "",
      confirmation: "",
      token: "",
    }));
  };
  const run = async (
    action: (signal: AbortSignal) => Promise<void>,
    browser = false,
  ) => {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setOauth(browser);
    setError("");
    setMessage("");
    try {
      await action(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (String(cause).includes("account.emailUnconfirmed")) {
        setMode("verify");
        setSubmitted(false);
      }
      setError(accountError(cause));
    } finally {
      if (request.current === controller) request.current = null;
      setBusy(false);
      setOauth(false);
      setSubmitted(false);
      setValues((previous) => ({
        ...previous,
        password: "",
        confirmation: "",
      }));
    }
  };
  const submit = async () => {
    if (!session?.configured || waiting) return;
    setSubmitted(true);
    const firstInvalid = (Object.keys(issues) as LoginFieldName[])[0];
    if (firstInvalid) {
      document.getElementById(`${id}-${firstInvalid}`)?.focus();
      return;
    }
    await run(async (signal) => {
      const email = values.email.trim();
      let next: AccountSession | undefined;
      if (mode === "login")
        next = await userAccounts.login(email, values.password, { signal });
      else if (mode === "register") {
        next = await userAccounts.register(
          {
            email,
            password: values.password,
            displayName: values.displayName.trim(),
          },
          { signal },
        );
        if (!next.user) {
          setMode("verify");
          setSubmitted(false);
          setMessage(text("registrationSent"));
        }
      } else if (mode === "verify")
        next = await userAccounts.verifyEmail(email, values.token.trim(), {
          signal,
        });
      else if (mode === "forgot") {
        await userAccounts.requestPasswordReset(email, { signal });
        setMode("reset");
        setSubmitted(false);
        setMessage(text("codeSent"));
      } else
        next = await userAccounts.completePasswordReset(
          email,
          values.token.trim(),
          values.password,
          { signal },
        );
      if (next?.user) onAuthenticated(next);
    });
  };
  const signInWith = (provider: AccountLoginProvider) =>
    void run(async (signal) => {
      const next = await userAccounts.loginOAuth(provider, { signal });
      if (!signal.aborted) onAuthenticated(next);
    }, true);
  const heading = {
    login: "signIn",
    register: "createAccount",
    verify: "verifyEmail",
    forgot: "resetPassword",
    reset: "resetPassword",
  } as const;
  const submitLabel = {
    login: "signIn",
    register: "createAccount",
    verify: "verify",
    forgot: "sendCode",
    reset: "savePassword",
  } as const;
  return (
    <main className="account-login">
      <section
        className="account-login-card"
        aria-labelledby="account-login-title"
      >
        <div className="account-login-illustration" aria-hidden="true">
          <img
            className="account-login-art-light"
            src={illustration}
            alt=""
            draggable={false}
          />
          <img
            className="account-login-art-dark"
            src={darkIllustration}
            alt=""
            draggable={false}
          />
        </div>
        <div className="account-login-drag-region" aria-hidden="true" />
        <div className="account-login-brand">
          <YomniLogo />
          <span>Yomni</span>
        </div>
        <IconButton
          className="account-login-close"
          aria-label={text("closeSignIn")}
          title={text("closeSignIn")}
          onClick={() => {
            request.current?.abort();
            void platform.window
              .close()
              .catch((cause) => setError(accountError(cause)));
          }}
        >
          <X size={15} />
        </IconButton>
        <div className="account-login-content">
          <div className="account-login-form-content">
            <h1 id="account-login-title">{text(heading[mode])}</h1>
            {!session?.configured ? (
              <p role="alert" className="account-error">
                {loadError || text("notConfigured")}
              </p>
            ) : (
              <>
                {["login", "register"].includes(mode) && (
                  <>
                    <div className="account-login-providers">
                      {(["google", "github"] as const).map((provider) => (
                        <Tooltip
                          key={provider}
                          content={
                            session.providers.includes(provider)
                              ? undefined
                              : text("providerComingSoon")
                          }
                        >
                          <span className="account-login-provider">
                            <Button
                              variant="outline"
                              aria-label={text(
                                provider === "google"
                                  ? "continueGoogle"
                                  : "continueGithub",
                              )}
                              disabled={
                                waiting || !session.providers.includes(provider)
                              }
                              onClick={() => signInWith(provider)}
                            >
                              <img
                                className={
                                  provider === "github"
                                    ? "account-provider-github"
                                    : undefined
                                }
                                src={
                                  provider === "google"
                                    ? googleLogo
                                    : githubLogo
                                }
                                alt=""
                                aria-hidden="true"
                              />
                              <span>
                                {provider === "google" ? "Google" : "GitHub"}
                              </span>
                              {!session.providers.includes(provider) && (
                                <span className="account-login-provider-status">
                                  {text("comingSoon")}
                                </span>
                              )}
                            </Button>
                          </span>
                        </Tooltip>
                      ))}
                    </div>
                    <div className="account-login-divider">
                      <span>{text("or")}</span>
                    </div>
                  </>
                )}
                <form
                  className="account-login-form"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                  }}
                >
                  <fieldset disabled={waiting}>
                    <div className="account-login-fields">
                      <LoginField
                        {...field("email")}
                        label={text("email")}
                        type="email"
                        autoComplete="email"
                        autoFocus
                        required
                        maxLength={254}
                        spellCheck={false}
                        autoCapitalize="none"
                        readOnly={["verify", "reset"].includes(mode)}
                      />
                      {mode === "register" && (
                        <LoginField
                          {...field("displayName")}
                          label={text("displayNameOptional")}
                          autoComplete="nickname"
                          maxLength={80}
                        />
                      )}
                      {["verify", "reset"].includes(mode) && (
                        <LoginField
                          {...field("token")}
                          label={text("verificationCode")}
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          required
                          maxLength={10}
                        />
                      )}
                      {["login", "register", "reset"].includes(mode) && (
                        <LoginField
                          {...field("password")}
                          label={text(
                            mode === "reset" ? "newPassword" : "password",
                          )}
                          password
                          required
                          maxLength={200}
                          autoComplete={
                            mode === "login"
                              ? "current-password"
                              : "new-password"
                          }
                        />
                      )}
                      {["register", "reset"].includes(mode) && (
                        <LoginField
                          {...field("confirmation")}
                          label={text("confirmPassword")}
                          password
                          required
                          autoComplete="new-password"
                          maxLength={200}
                        />
                      )}
                    </div>
                    <Button
                      type="submit"
                      variant="primary"
                      className="account-login-submit"
                      loading={busy && !oauth}
                    >
                      {text(submitLabel[mode])}
                    </Button>
                  </fieldset>
                </form>
                <div className="account-login-feedback" aria-live="polite">
                  {(error || loadError) && (
                    <p role="alert" className="account-error">
                      {error || loadError}
                    </p>
                  )}
                  {message && <p role="status">{message}</p>}
                  {oauth && (
                    <>
                      <p role="status">{text("waitingBrowser")}</p>
                      <Button
                        size="small"
                        variant="quiet"
                        onClick={() => request.current?.abort()}
                      >
                        {text("cancel")}
                      </Button>
                    </>
                  )}
                </div>
                <div className="account-login-links">
                  {mode === "login" ? (
                    <>
                      <Button
                        variant="quiet"
                        size="small"
                        disabled={waiting}
                        onClick={() => switchMode("register")}
                      >
                        {text("createAccount")}
                      </Button>
                      <Button
                        variant="quiet"
                        size="small"
                        disabled={waiting}
                        onClick={() => switchMode("forgot")}
                      >
                        {text("forgotPassword")}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="quiet"
                        size="small"
                        disabled={waiting}
                        onClick={() => switchMode("login")}
                      >
                        {text("back")}
                      </Button>
                      {["verify", "reset"].includes(mode) && (
                        <Button
                          variant="quiet"
                          size="small"
                          disabled={waiting}
                          onClick={() =>
                            void run(async (signal) => {
                              if (mode === "verify")
                                await userAccounts.resendVerification(
                                  values.email.trim(),
                                  { signal },
                                );
                              else
                                await userAccounts.requestPasswordReset(
                                  values.email.trim(),
                                  { signal },
                                );
                              setMessage(text("codeSent"));
                            })
                          }
                        >
                          {text("resendCode")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
                {mode === "login" && (
                  <Button
                    variant="quiet"
                    size="small"
                    className="account-login-refresh"
                    disabled={waiting}
                    onClick={() =>
                      void run(async (signal) =>
                        onAuthenticated(await userAccounts.session({ signal })),
                      )
                    }
                  >
                    {text("refresh")}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
