import type { Messages } from './index';

const de: Messages = {
  'app.name': 'PotteryRibs',

  'collections.title': 'Kollektionen',
  'collections.empty': 'Noch keine Kollektionen. Lege eine an, um Formen zu entwerfen.',
  'collections.new': 'Neue Kollektion',
  'collections.namePlaceholder': 'Name der Kollektion',
  'collections.forms': '{n} Formen',
  'collections.rename': 'Umbenennen',
  'collections.delete': 'Löschen',
  'collections.confirmDelete':
    'Kollektion „{name}“ löschen? Formen, die nur in dieser Kollektion liegen, werden mitgelöscht. Das lässt sich nicht rückgängig machen.',

  'forms.new': 'Neue Form',
  'forms.untitled': 'Ohne Titel',
  'forms.empty': 'Hier gibt es noch keine Formen.',
  'forms.filter': 'Filtern',
  'forms.name': 'Name',
  'forms.status': 'Status',
  'forms.duplicate': 'Duplizieren',
  'forms.copyName': '{name} (Kopie)',
  'forms.delete': 'Form löschen',
  'forms.confirmDelete': 'Form „{name}“ löschen? Das lässt sich nicht rückgängig machen.',
  'forms.confirmDeleteShared':
    'Form „{name}“ löschen? Sie liegt noch in {n} weiteren Kollektion(en) und verschwindet dort auch. Das lässt sich nicht rückgängig machen.',

  'status.draft': 'Entwurf',
  'status.testing': 'Test',
  'status.production': 'Produktion',

  'save.saved': 'Gespeichert',
  'save.pending': 'Speichert …',
  'save.error': 'Nicht gespeichert',

  'editor.canvas': 'Seitenansicht des Gefäßes',
  'editor.hint': 'Punkte ziehen · auf die Kontur klicken fügt einen Punkt hinzu · Entf oder Doppelklick entfernt ihn',
  'editor.addPoint': 'Punkt hinzufügen',
  'editor.point': 'Punkt auf der Wand',
  'editor.pointHint': 'Ziehen formt die Wand. Doppelklick oder Entf entfernt den Punkt.',
  'editor.rim': 'Rand',
  'editor.rimHint': 'Ziehen ändert Höhe und Durchmesser (die Form skaliert mit). Mit Alt/Option bewegt sich nur der Rand.',
  'editor.junction': 'Fuß: Übergang von der Wand zum Fuß',
  'editor.ringOuter': 'Fußring, Außenkante',
  'editor.ringInner': 'Fußring, Innenkante',
  'editor.innerRingOuter': 'Zweiter Fußring, Außenkante',
  'editor.innerRingInner': 'Zweiter Fußring, Innenkante',
  'editor.recess': 'Tiefe der Ausdrehung',
  'editor.undo': 'Rückgängig',
  'editor.redo': 'Wiederholen',
  'editor.locked':
    'Diese Form ist in Produktion und gesperrt. Setze den Status auf Entwurf oder Test, um die Form zu ändern.',

  'info.capacity': 'Fassungsvermögen',
  'info.clay': 'Ton abwiegen',
  'info.wetSize': 'Drehmaß (nass)',
  'info.maxDiameter': 'Breiteste Stelle',

  'glaze.title': 'Glasur',
  'glaze.matte': 'Matt',
  'glaze.satin': 'Seidig',
  'glaze.gloss': 'Glänzend',
  'glaze.inside': 'Innen glasiert',
  'glaze.color.white': 'Weiß',
  'glaze.color.cream': 'Creme',
  'glaze.color.celadon': 'Seladon',
  'glaze.color.blue': 'Blau',
  'glaze.color.tenmoku': 'Tenmoku',
  'glaze.color.black': 'Schwarz',
  'glaze.color.rust': 'Rost',
  'glaze.color.clay': 'Unglasiert',

  'foot.title': 'Fuß',
  'foot.ring': 'Ausgedrehter Fußring',
  'foot.innerRing': 'Zweiter Fußring (große Teller)',

  'rib.title': 'Rippe',
  'rib.bevel': 'Fase',
  'rib.bevel.none': 'Keine',
  'rib.bevel.right': 'Rechtshänder',
  'rib.bevel.left': 'Linkshänder',
  'rib.batLocator': 'Bat Locator',
  'rib.batDiameter': 'Bat-Durchmesser',
  'rib.thickness': 'Stärke',
  'rib.size': 'Rippe {w} × {h} mm (Nassmaß)',
  'rib.batTooSmall': 'Der Bat ist kleiner als der Fuß: kein Bat Locator.',

  'export.stl': '3D-Druck (STL)',
  'export.svg': 'Laser (SVG)',
  'export.saved': 'Gespeichert.',

  'advanced.title': 'Erweitert',
  'advanced.shrinkage': 'Schwindung',
  'advanced.wallThickness': 'Wandstärke',
  'advanced.minRibWidth': 'Min. Rippenbreite',
  'advanced.minRibWidthHint': '0 = automatisch. Die Rippe ist nie schmaler, als die Form es braucht.',

  'common.create': 'Anlegen',
  'common.cancel': 'Abbrechen',
  'common.error': 'Da ist etwas schiefgegangen: {message}',
};

export default de;
