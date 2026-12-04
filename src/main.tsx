import { render } from 'preact'
import { App } from './app'
import { LocaleProvider } from './lib/i18n'
import './index.css'
import './styles/motion.css'

render(<LocaleProvider><App /></LocaleProvider>, document.getElementById('app')!)
