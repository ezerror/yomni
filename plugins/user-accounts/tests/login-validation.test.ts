import { expect, it } from "vitest";
import { validateLogin, type LoginValues } from "../ui/login-validation";
const values: LoginValues = {
  email: "person@example.com",
  displayName: "",
  password: "correct-password",
  confirmation: "correct-password",
  token: "123456",
};
it("accepts email addresses and permits existing passwords shorter than registration policy", () => {
  expect(validateLogin({ ...values, password: "short" }, "login")).toEqual({});
  expect(
    validateLogin({ ...values, password: "short" }, "register"),
  ).toHaveProperty("password", "passwordLength");
});
it("validates the fields required by registration, verification and recovery", () => {
  expect(validateLogin(values, "register")).toEqual({});
  expect(
    validateLogin({ ...values, email: "local-user" }, "login"),
  ).toHaveProperty("email", "emailInvalid");
  expect(
    validateLogin({ ...values, confirmation: "different" }, "reset"),
  ).toHaveProperty("confirmation", "passwordMismatch");
  expect(
    validateLogin({ ...values, token: "broken" }, "verify"),
  ).toHaveProperty("token", "codeInvalid");
  expect(
    validateLogin({ ...values, password: "", confirmation: "" }, "forgot"),
  ).toEqual({});
});
