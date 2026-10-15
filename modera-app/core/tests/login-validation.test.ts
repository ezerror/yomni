import { expect, it } from "vitest";
import {
  validateLogin,
  type LoginValues,
} from "../apps/desktop/src/renderer/src/features/accounts/login-validation";

const valid: LoginValues = {
  username: "admin",
  displayName: "",
  password: "A-password-123",
  confirmation: "A-password-123",
};

it("accepts all four administrator fields in one submission and an optional display name", () => {
  expect(validateLogin(valid, true)).toEqual({});
  expect(validateLogin({ ...valid, username: " admin " }, true)).toEqual({});
});
it("validates required and formatted usernames before invoking the host", () => {
  expect(validateLogin({ ...valid, username: " " }, true).username).toBe(
    "usernameRequired",
  );
  expect(validateLogin({ ...valid, username: "ab" }, true).username).toBe(
    "usernameLength",
  );
  expect(validateLogin({ ...valid, username: "bad name" }, true).username).toBe(
    "usernameFormat",
  );
  expect(
    validateLogin({ ...valid, displayName: "x".repeat(81) }, true).displayName,
  ).toBe("displayNameLength");
});
it("checks the password length while confirmation only checks presence and equality", () => {
  expect(
    validateLogin({ ...valid, password: "short", confirmation: "short" }, true),
  ).toEqual({ password: "passwordLength" });
  expect(validateLogin({ ...valid, confirmation: "1" }, true)).toEqual({
    confirmation: "passwordMismatch",
  });
  expect(validateLogin({ ...valid, confirmation: "" }, true)).toEqual({
    confirmation: "confirmationRequired",
  });
});
it("does not apply new-password or confirmation rules to an existing account login", () => {
  expect(
    validateLogin({ ...valid, password: "legacy", confirmation: "" }, false),
  ).toEqual({});
  expect(validateLogin({ ...valid, password: "" }, false)).toEqual({
    password: "passwordRequired",
  });
  expect(validateLogin({ ...valid, password: "x".repeat(201) }, false)).toEqual(
    { password: "passwordTooLong" },
  );
});
