import React from "react";
type Props = { id: string; generation: number; children: React.ReactNode };
/** Keep measured viewports alive; hiding must not resize them to zero. */
export class RetainedReview extends React.Component<
  Props,
  { generation: number; pages: Map<string, React.ReactNode> }
> {
  state = {
    generation: this.props.generation,
    pages: new Map<string, React.ReactNode>(),
  };
  static getDerivedStateFromProps(
    props: Props,
    state: RetainedReview["state"],
  ) {
    const pages =
      props.generation === state.generation
        ? new Map(state.pages)
        : new Map<string, React.ReactNode>();
    pages.delete(props.id);
    pages.set(props.id, props.children);
    while (pages.size > 6) pages.delete(pages.keys().next().value!);
    return { generation: props.generation, pages };
  }
  render() {
    return (
      <div className="review-viewports">
        {/* Keep LRU updates from moving live diff custom elements in the DOM. */}
        {[...this.state.pages]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, children]) => (
            <div
              key={id}
              className="review-retained"
              inert={id !== this.props.id}
              aria-hidden={id !== this.props.id}
              style={{
                visibility: id === this.props.id ? "visible" : "hidden",
                zIndex: id === this.props.id ? 1 : 0,
              }}
            >
              {children}
            </div>
          ))}
      </div>
    );
  }
}
