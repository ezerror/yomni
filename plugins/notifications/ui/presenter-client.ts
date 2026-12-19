// The presenter and Inbox are independently bundled entries. Keep the
// navigation address on their shared document only while the presenter lives.
// Targets and permissions are always resolved by the notification owner.
const presenter = Symbol.for("yomni.notifications.presenter");
type View = Document & { [presenter]?: { clientId: string } };

export function bindPresenter(view: View, clientId: string) {
  const binding = { clientId };
  view[presenter] = binding;
  return () => {
    if (view[presenter] === binding) delete view[presenter];
  };
}

export function presenterClient(view: View): string | undefined {
  return view[presenter]?.clientId;
}
