import { renderApp } from "./App"
import "./styles.css"

const root = document.querySelector<HTMLElement>("#app")
if (!root) {
  throw new Error("#app root element is missing")
}

renderApp(root)
