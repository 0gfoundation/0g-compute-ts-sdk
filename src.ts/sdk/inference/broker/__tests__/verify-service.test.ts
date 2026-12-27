import { expect } from 'chai'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as sinon from 'sinon'
import type { AttestationReport } from '../verifier'
import { Verifier } from '../verifier'

const SIGNER = '0xDC1A4da6BdCD90c20d7FF53a6cDc11fBf0E2303C'
const OTHER_SIGNER = '0x000000000000000000000000000000000000dEaD'
const PROVIDER = '0x1111111111111111111111111111111111111111'

function makeReport(signer: string = SIGNER, tampered = false) {
    const appCompose = '{"docker_compose_file":"services: {}"}'
    const composeHash = createHash('sha256').update(appCompose).digest('hex')
    const reportData = Buffer.alloc(64)
    reportData.write(signer, 'utf-8')

    return {
        report_data: reportData.toString('base64'),
        tcb_info: { app_compose: tampered ? `${appCompose} ` : appCompose },
        event_log: [{ event: 'compose-hash', event_payload: composeHash }],
    } as AttestationReport
}

describe('Verifier.verifyService', () => {
    let outputDir: string

    beforeEach(() => {
        outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-service-'))
    })

    afterEach(() => {
        sinon.restore()
        fs.rmSync(outputDir, { recursive: true, force: true })
    })

    function verify(
        additionalInfo: Record<string, unknown>,
        report: AttestationReport,
        llmReport?: AttestationReport
    ) {
        const verifier = new Verifier(
            {} as any,
            {} as any,
            {} as any,
            {} as any
        )
        sinon.stub(verifier as any, 'getService').resolves({
            url: 'https://provider.example',
            model: 'test-model',
            teeSignerAddress: SIGNER,
            additionalInfo: JSON.stringify(additionalInfo),
        } as any)
        sinon.stub(verifier, 'getQuote').resolves({
            rawReport: JSON.stringify(report),
            signingAddress: '',
        })
        sinon.stub(verifier, 'getQuoteInLLMServer').resolves({
            rawReport: JSON.stringify(llmReport ?? {}),
            signingAddress: '',
        })
        return verifier.verifyService(PROVIDER, outputDir)
    }

    it('succeeds when the signer and compose checks pass', async () => {
        const result = await verify({ TEEVerifier: 'dstack' }, makeReport())

        expect(result.success).to.equal(true)
        expect(result.status).to.equal('passed')
    })

    it('fails when the report signer is not the contract signer', async () => {
        const result = await verify(
            { TEEVerifier: 'dstack' },
            makeReport(OTHER_SIGNER)
        )

        expect(result.success).to.equal(false)
        expect(result.status).to.equal('failed')
        expect(result.signerVerification?.allMatch).to.equal(false)
        expect(result.composeVerification?.passed).to.equal(true)
    })

    it('fails when the report has no signer', async () => {
        const report = makeReport()
        delete report.report_data

        const result = await verify({ TEEVerifier: 'dstack' }, report)

        expect(result.success).to.equal(false)
        expect(result.status).to.equal('failed')
    })

    it('fails when the compose hash does not match', async () => {
        const result = await verify(
            { TEEVerifier: 'dstack' },
            makeReport(SIGNER, true)
        )

        expect(result.success).to.equal(false)
        expect(result.status).to.equal('failed')
        expect(result.signerVerification?.allMatch).to.equal(true)
        expect(result.composeVerification?.passed).to.equal(false)
    })

    it('still returns the reports and steps when a check fails', async () => {
        const result = await verify(
            { TEEVerifier: 'dstack' },
            makeReport(OTHER_SIGNER)
        )

        expect(result.reportsGenerated).to.deep.equal(['combined'])
        expect(result.reportsData?.combined).to.be.an('object')
        expect(result.steps?.length).to.be.greaterThan(0)
    })

    describe('with separate broker and LLM reports', () => {
        const separated = { TEEVerifier: 'dstack', TargetSeparated: true }

        it('succeeds when both compose checks pass', async () => {
            const result = await verify(separated, makeReport(), makeReport())

            expect(result.success).to.equal(true)
        })

        it('fails when the LLM compose hash does not match', async () => {
            const result = await verify(
                separated,
                makeReport(),
                makeReport(SIGNER, true)
            )

            expect(result.success).to.equal(false)
        })

        it('fails when the LLM report has no event log to check', async () => {
            const llmReport = makeReport()
            delete llmReport.event_log

            const result = await verify(separated, makeReport(), llmReport)

            expect(result.success).to.equal(false)
            expect(result.composeVerification?.passed).to.equal(false)
            expect(result.composeVerification?.details.llm.error).to.be.a(
                'string'
            )
        })

        it('fails when the LLM event log cannot be read', async () => {
            const llmReport = {
                ...makeReport(),
                event_log: 'not json',
            } as unknown as AttestationReport

            const result = await verify(separated, makeReport(), llmReport)

            expect(result.success).to.equal(false)
            expect(result.composeVerification?.details.llm.error).to.be.a(
                'string'
            )
        })

        it('needs only the broker report for a centralized provider', async () => {
            const result = await verify(
                { ...separated, ProviderType: 'centralized' },
                makeReport()
            )

            expect(result.success).to.equal(true)
        })
    })

    it('does not report cryptopilot as verified, since nothing is checked', async () => {
        const result = await verify(
            { TEEVerifier: 'cryptopilot' },
            makeReport()
        )

        expect(result.success).to.equal(false)
        expect(result.status).to.equal('unsupported')
    })

    it('does not report an unknown TEE verifier as verified', async () => {
        const result = await verify({ TEEVerifier: 'other' }, makeReport())

        expect(result.success).to.equal(false)
        expect(result.status).to.equal('unsupported')
    })

    it('reports a signer mismatch as failed for an unknown TEE verifier', async () => {
        const result = await verify(
            { TEEVerifier: 'other' },
            makeReport(OTHER_SIGNER)
        )

        expect(result.success).to.equal(false)
        expect(result.status).to.equal('failed')
    })
})
