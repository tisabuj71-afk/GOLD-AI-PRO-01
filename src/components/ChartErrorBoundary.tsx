import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ChartErrorBoundaryProps {
  children: ReactNode;
  onRetry?: () => void;
}

interface ChartErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ChartErrorBoundary extends Component<
  ChartErrorBoundaryProps,
  ChartErrorBoundaryState
> {
  state: ChartErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ChartErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected chart rendering error.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Handled via fallback UI state
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onRetry?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-[390px] sm:h-[520px] lg:h-[600px] w-full flex-col items-center justify-center gap-4 rounded-xl border border-[#EF4444]/35 bg-[#07080A] p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 text-[#EF4444]">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div className="max-w-md space-y-1.5">
            <h3 className="text-base font-semibold text-[#F9FAFB]">
              Chart Rendering Recovery
            </h3>
            <p className="text-xs leading-relaxed text-[#9CA3AF]">
              {this.state.message}
            </p>
          </div>
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#12161F] px-4 py-2 text-xs font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/15"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry Chart
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
