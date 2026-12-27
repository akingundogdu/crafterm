// How a work status for finished work may be called, as foldTitle writes it. None is built in, so
// it is known by its title.
const DONE_TITLES = ['done', 'bitti', 'tamamlandi']

const foldTitle = (title: string): string =>
  title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\p{M}/gu, '').replace(/ı/g, 'i').trim()

export const isDoneTitle = (title: string): boolean => DONE_TITLES.includes(foldTitle(title))
