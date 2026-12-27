import { expect } from 'chai'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
// Load the SDK entry first: importing ../verifier directly hits the circular
// import between fine-tuning/broker/base and sdk/broker.
import '../../../index'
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
    }
}

describe('Fine-tuning Verifier.verifyService', () => {
    let outputDir: string

    beforeEach(() => {
        outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-service-'))
    })

    afterEach(() => {
        fs.rmSync(outputDir, { recursive: true, force: true })
    })

    function verify(report: object) {
        const contract = {
            getService: async () => ({
                url: 'https://provider.example',
                teeSignerAddress: SIGNER,
            }),
        }
        const servingProvider = {
            getQuote: async () => ({ rawReport: JSON.stringify(report) }),
        }
        const verifier = new Verifier(
            contract as any,
            {} as any,
            servingProvider as any
        )
        return verifier.verifyService(PROVIDER, outputDir)
    }

    it('succeeds when the signer and compose checks pass', async () => {
        const result = await verify(makeReport())

        expect(result.success).to.equal(true)
    })

    it('fails when the report signer is not the contract signer', async () => {
        const result = await verify(makeReport(OTHER_SIGNER))

        expect(result.success).to.equal(false)
        expect(result.signerVerification?.allMatch).to.equal(false)
    })

    it('fails when the compose hash does not match', async () => {
        const result = await verify(makeReport(SIGNER, true))

        expect(result.success).to.equal(false)
        expect(result.composeVerification?.passed).to.equal(false)
    })

    it('fails when the report has no event log to check', async () => {
        const report: Partial<ReturnType<typeof makeReport>> = makeReport()
        delete report.event_log

        const result = await verify(report)

        expect(result.success).to.equal(false)
    })
})
