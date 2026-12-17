'use client'

import { logError } from "@/lib/logger";
import { usePrivy } from '@privy-io/react-auth'
import { useState, useEffect, use } from 'react'
import { Copy, ExternalLink, FileDown, XCircle } from 'lucide-react'

export default function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const { getAccessToken } = usePrivy()
  const [invoice, setInvoice] = useState<any>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isDownloading, setIsDownloading] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [showCancelConfirm, setShowCancelConfirm] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)

  useEffect(() => {
    async function fetchInvoice() {
      try {
        const token = await getAccessToken()
        const res = await fetch(`/api/invoices/${id}`, { headers: { Authorization: `Bearer ${token}` } })
        if (res.ok) setInvoice(await res.json())
      } finally {
        setIsLoading(false)
      }
    }
    fetchInvoice()
  }, [id, getAccessToken])

  const copyLink = () => navigator.clipboard.writeText(invoice?.paymentLink)

  const cancelInvoice = async () => {
    setIsCancelling(true)
    setCancelError(null)
    try {
      const token = await getAccessToken()
      const res = await fetch(`/api/invoices/${id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to cancel invoice')
      }
      setInvoice((prev: any) => ({ ...prev, status: 'cancelled' }))
      setShowCancelConfirm(false)
    } catch (error: any) {
      setCancelError(error.message || 'Failed to cancel invoice')
    } finally {
      setIsCancelling(false)
    }
  }

  const downloadPDF = async () => {
    setIsDownloading(true)
    try {
      const token = await getAccessToken()
      const res = await fetch(`/api/invoices/${id}/pdf`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) throw new Error('Failed to generate PDF')
      
      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${invoice.invoiceNumber}.pdf`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.URL.revokeObjectURL(url)
    } catch (error) {
      logError(error, { context: 'PDF download failed:' })
      alert('Failed to download PDF')
    } finally {
      setIsDownloading(false)
    }
  }

  if (isLoading) return <div className="animate-pulse">Loading...</div>
  if (!invoice) return <div>Invoice not found</div>

  const statusClass = invoice.status === 'paid' ? 'bg-green-100 text-green-800' : invoice.status === 'pending' ? 'bg-yellow-100 text-yellow-800' : 'bg-gray-100 text-gray-800'

  return (
    <div className="max-w-2xl mx-auto">
      <div className="bg-white rounded-xl border border-brand-border p-6">
        <div className="flex justify-between items-start mb-6">
          <div>
            <h1 className="text-2xl font-bold text-brand-black">{invoice.invoiceNumber}</h1>
            <p className="text-brand-gray">{invoice.clientEmail}</p>
          </div>
          <span className={`px-3 py-1 rounded-full text-sm font-medium ${statusClass}`}>{invoice.status.toUpperCase()}</span>
        </div>

        <div className="border-t border-brand-border pt-4 mb-4">
          <p className="text-brand-gray mb-2">{invoice.description}</p>
          <p className="text-3xl font-bold text-brand-black">${Number(invoice.amount).toFixed(2)}</p>
        </div>

        <div className="bg-brand-light rounded-lg p-4 mb-4">
          <p className="text-sm text-brand-gray mb-2">Payment Link</p>
          <div className="flex items-center gap-2">
            <input type="text" value={invoice.paymentLink} readOnly className="flex-1 px-3 py-2 bg-white border border-brand-border rounded-lg text-sm" />
            <button onClick={copyLink} className="p-2 bg-brand-black text-white rounded-lg hover:bg-gray-800"><Copy className="w-4 h-4" /></button>
            <a href={invoice.paymentLink} target="_blank" rel="noopener noreferrer" className="p-2 border border-brand-border rounded-lg hover:bg-brand-light"><ExternalLink className="w-4 h-4" /></a>
          </div>
        </div>

        {/* Download PDF Button */}
        <button
          onClick={downloadPDF}
          disabled={isDownloading}
          className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-brand-black text-white rounded-xl hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <FileDown className="w-5 h-5" />
          {isDownloading ? 'Generating PDF...' : 'Download Invoice PDF'}
        </button>

        {/* Cancel Invoice Button — only for pending invoices */}
        {invoice.status === 'pending' && (
          <div className="mt-3">
            <button
              onClick={() => { setCancelError(null); setShowCancelConfirm(true) }}
              disabled={isCancelling}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 border border-red-300 text-red-600 rounded-xl hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm"
            >
              <XCircle className="w-4 h-4" />
              Cancel Invoice
            </button>
          </div>
        )}

        {/* Cancel error message */}
        {cancelError && (
          <p className="mt-2 text-sm text-red-600 text-center">{cancelError}</p>
        )}
      </div>

      {/* Confirmation dialog */}
      {showCancelConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl border border-brand-border p-6 max-w-sm w-full mx-4 shadow-lg">
            <h2 className="text-lg font-semibold text-brand-black mb-2">Cancel Invoice?</h2>
            <p className="text-brand-gray text-sm mb-6">
              Are you sure you want to cancel this invoice? This cannot be undone.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowCancelConfirm(false)}
                disabled={isCancelling}
                className="flex-1 py-2 px-4 border border-brand-border rounded-lg text-sm hover:bg-brand-light disabled:opacity-50 transition-colors"
              >
                Keep Invoice
              </button>
              <button
                onClick={cancelInvoice}
                disabled={isCancelling}
                className="flex-1 py-2 px-4 bg-red-600 text-white rounded-lg text-sm hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isCancelling ? 'Cancelling...' : 'Yes, Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

