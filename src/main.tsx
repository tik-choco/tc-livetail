import { render } from 'preact'
import { App } from './app'
import { LocaleProvider } from './lib/i18n'
import { openSharedView } from './share-invite'
import './index.css'
import './styles/motion.css'

const shared = openSharedView()
render(<LocaleProvider><App shared={shared} /></LocaleProvider>, document.getElementById('app')!)
