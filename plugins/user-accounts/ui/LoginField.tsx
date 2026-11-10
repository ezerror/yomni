import { useState, type InputHTMLAttributes } from "react";
import { Input, IconButton } from "@anypal/ui/primitives";
import { Eye, EyeOff } from "@anypal/ui/icons";
import { useAccountText } from "./account-ui";

export function LoginField({
  id,
  label,
  password = false,
  error,
  hint,
  type,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> & {
  id: string;
  label: string;
  password?: boolean;
  error?: string | undefined;
  hint?: string | undefined;
  onChange?: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const text = useAccountText();
  const toggleLabel = text(visible ? "hidePassword" : "showPassword");
  return (
    <Input
      {...props}
      className="account-login-field"
      id={id}
      label={label}
      type={password ? (visible ? "text" : "password") : (type ?? "text")}
      {...(error ? { error } : {})}
      {...(hint ? { hint } : {})}
      rightIcon={
        password ? (
          <IconButton
            className="account-password-toggle"
            aria-label={toggleLabel}
            title={toggleLabel}
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff size={14} /> : <Eye size={14} />}
          </IconButton>
        ) : undefined
      }
    />
  );
}
