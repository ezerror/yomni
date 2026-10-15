import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "@modera/ui/icons";
import { useAccountLabel } from "./account-ui";

export function LoginField({
  id,
  label,
  password = false,
  error,
  hint,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  password?: boolean;
  error?: string | undefined;
  hint?: string | undefined;
}) {
  const [visible, setVisible] = useState(false);
  const text = useAccountLabel();
  const messageId = `${id}-message`;
  return (
    <div className="account-login-field">
      <label htmlFor={id}>{label}</label>
      <div className="account-login-control">
        <input
          {...props}
          id={id}
          type={password ? (visible ? "text" : "password") : "text"}
          aria-invalid={error ? true : undefined}
          aria-describedby={messageId}
        />
        {password && (
          <button
            type="button"
            className="account-password-toggle"
            aria-label={
              visible
                ? text(`隐藏${label}`, `Hide ${label.toLowerCase()}`)
                : text(`显示${label}`, `Show ${label.toLowerCase()}`)
            }
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        )}
      </div>
      <p
        id={messageId}
        className={`account-login-field-message${error ? " account-error" : ""}`}
        aria-live="polite"
      >
        {error || hint || "\u00a0"}
      </p>
    </div>
  );
}
