'use client'

import Link from 'next/link'
import { FileText, Plus } from 'lucide-react'
import { usePrivy } from '@privy-io/react-auth'
import { useState, useEffect, useCallback } from 'react'
import { InvoiceCard } from '@/components/invoices/invoice-card'
import { PageSkeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'

interface InvoiceItem {
  id: string
  invoiceNumber: string
  clientEmail: string
  description: string
  amount: number
  status: string
  paymentLink: string
}

export default function InvoicesPage() {
  const { getAccessToken } = usePrivy()
  const [invoices, setInvoices] = useState<InvoiceItem[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchInvoices = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      const token = await getAccessToken()
      const res = await fetch('/api/invoices', {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const message =
          typeof body?.error === 'string'
            ? body.error
            : body?.error?.message || 'Failed to load invoices. Please try again.'
        throw new Error(message)
      }
      const data = await res.json()
      setInvoices(data.invoices || [])
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load invoices. Please try again.',
      )
    } finally {
      setIsLoading(false)
    }
  }, [getAccessToken])

  useEffect(() => {
    fetchInvoices()
  }, [fetchInvoices])

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-3xl font-bold text-brand-black">Invoices</h1>
          <p className="text-brand-gray">Manage your invoices and payment links</p>
        </div>
        <Link
          href="/dashboard/invoices/new"
          className="flex items-center gap-2 px-4 py-2.5 bg-brand-black text-white rounded-lg font-medium hover:bg-gray-800 transition-colors"
        >
          <Plus className="w-5 h-5" aria-hidden="true" />
          New Invoice
        </Link>
      </div>

      {isLoading ? (
        <PageSkeleton count={3} layout="grid" label="Loading invoices" />
      ) : error ? (
        <ErrorState
          title="Unable to load invoices"
          message={error}
          onRetry={fetchInvoices}
        />
      ) : invoices.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title="No invoices yet"
          description="Create your first invoice to generate a shareable payment link."
          action={
            <Link
              href="/dashboard/invoices/new"
              className="inline-flex items-center gap-2 rounded-lg bg-brand-black px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 transition-colors"
            >
              Create your first invoice
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {invoices.map((invoice) => (
            <InvoiceCard key={invoice.id} invoice={invoice} />
          ))}
        </div>
      )}
    </div>
  )
}
