import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')

describe('Repository governance & automation configs (#2092, #2094)', () => {
  it('defines bug, feature, and engineering issue forms and disables blank issues', () => {
    const configPath = path.join(ROOT, '.github/ISSUE_TEMPLATE/config.yml')
    const config = fs.readFileSync(configPath, 'utf8')
    expect(config).toContain('blank_issues_enabled: false')
    expect(config).toContain('security/advisories/new')

    for (const template of ['bug_report.yml', 'feature_request.yml', 'engineering_task.yml']) {
      const content = fs.readFileSync(
        path.join(ROOT, '.github/ISSUE_TEMPLATE', template),
        'utf8',
      )
      expect(content).toContain('required: true')
    }

    const securityMd = fs.readFileSync(path.join(ROOT, 'SECURITY.md'), 'utf8')
    expect(securityMd).toContain('Supported Versions')
    expect(securityMd).toContain('security/advisories/new')
  })

  it('configures Dependabot for npm and github-actions with weekly schedule and React major ignore', () => {
    const dependabot = fs.readFileSync(
      path.join(ROOT, '.github/dependabot.yml'),
      'utf8',
    )
    expect(dependabot).toContain('package-ecosystem: "npm"')
    expect(dependabot).toContain('package-ecosystem: "github-actions"')
    expect(dependabot).toContain('interval: "weekly"')
    expect(dependabot).toContain('open-pull-requests-limit:')
    expect(dependabot).toContain('dependency-name: "react"')
    expect(dependabot).toContain('version-update:semver-major')
  })
})
