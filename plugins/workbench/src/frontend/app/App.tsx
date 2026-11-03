import { Layout, type ApplicationLayoutProps } from "../../layout";

/** Shell entry composes regions supplied by public application contributions. */
export function App(props: ApplicationLayoutProps) {
  return <Layout {...props} />;
}
